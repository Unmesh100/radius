import CoreGraphics
import Foundation

public enum RadiusTabDragDirection: String, Codable, Equatable, Sendable {
  case down
  case up
}

public enum RadiusTabPreviewShape: String, Codable, Equatable, Sendable {
  case grouped
  case normal
  case pinned
}

public enum RadiusTabDragPlacement: Equatable, Sendable {
  case group(groupId: String, orderIndex: Int, tabIndex: Int)
  case normal(orderIndex: Int)
  case pinnedTab(index: Int?)
  case pinnedGroup(groupId: String, orderIndex: Int, tabIndex: Int)
  case tearout

  public var groupId: String? {
    switch self {
    case .group(let groupId, _, _), .pinnedGroup(let groupId, _, _):
      return groupId
    case .normal, .pinnedTab, .tearout:
      return nil
    }
  }

  public var orderIndex: Int? {
    switch self {
    case .group(_, let orderIndex, _),
      .normal(let orderIndex),
      .pinnedGroup(_, let orderIndex, _):
      return orderIndex
    case .pinnedTab, .tearout:
      return nil
    }
  }

  public var groupTabIndex: Int? {
    switch self {
    case .group(_, _, let tabIndex), .pinnedGroup(_, _, let tabIndex):
      return tabIndex
    case .normal, .pinnedTab, .tearout:
      return nil
    }
  }

  public var previewShape: RadiusTabPreviewShape {
    switch self {
    case .group, .pinnedGroup:
      return .grouped
    case .pinnedTab:
      return .pinned
    case .normal, .tearout:
      return .normal
    }
  }
}

public enum RadiusTabDragPreviewKind: String, Codable, Equatable, Sendable {
  case insideGroup
  case exitingGroup
  case outside
}

public struct RadiusTabDragPreviewState: Equatable, Sendable {
  public let kind: RadiusTabDragPreviewKind
  public let direction: RadiusTabDragDirection
  public let sourceGroupId: String?
  public let targetGroupId: String?
  public let targetGroupTabIndex: Int?
  public let targetOrderIndex: Int
}

public struct RadiusTabDragMemory: Equatable, Sendable {
  public var lastExitedGroupDirection: RadiusTabDragDirection?
  public var lastExitedGroupId: String?

  public init(
    lastExitedGroupDirection: RadiusTabDragDirection? = nil,
    lastExitedGroupId: String? = nil
  ) {
    self.lastExitedGroupDirection = lastExitedGroupDirection
    self.lastExitedGroupId = lastExitedGroupId
  }
}

public enum RadiusTabSourceGroupPlaceholderSide: String, Codable, Equatable, Sendable {
  case afterDraggedTab
  case beforeDraggedTab
}

public struct RadiusTabDragPlacementDecision: Equatable, Sendable {
  public let placement: RadiusTabDragPlacement
  public let previewState: RadiusTabDragPreviewState
  public let memory: RadiusTabDragMemory
  public let sourceGroupPlaceholderSide: RadiusTabSourceGroupPlaceholderSide?
  public let sourceOrderIndex: Int?
  public let structuralProjectionRequired: Bool
  public let targetItemID: String?
  public let targetPosition: RadiusTabDropPosition
}

private struct RadiusTabDragGroupGeometry {
  let group: RadiusNativeTabGroup
  let header: RadiusTabPresentationItem
  let memberRows: [RadiusTabPresentationItem]
  let top: CGFloat
  let bottom: CGFloat
}

/// Stateful native counterpart of Radius's sidebar placement reducer. The
/// output is the single source of truth for the preview shape, structural
/// projection, highlighted group, and release command.
public struct RadiusTabDragPlacementMachine: Equatable, Sendable {
  public private(set) var placement: RadiusTabDragPlacement?
  public private(set) var previewState: RadiusTabDragPreviewState?
  public private(set) var memory = RadiusTabDragMemory()
  public private(set) var structuralProjectionRequired = false

  private var draggedTabIds: [Int] = []
  private var sourceGroupId: String?
  private var sourceOrderIndex: Int?
  private var sourcePinned = false
  private var beganWithEmptyPinnedSection = false
  private var emptyPinnedActivationBoundary: CGFloat?
  private var previousPoint: CGPoint = .zero
  private var lastAcceptedPoint: CGPoint = .zero
  private var lastAcceptedDirection: RadiusTabDragDirection?
  private var lastAcceptedMovement: CGPoint = .zero
  private var lastAcceptedTargetItemID: String?
  private var lastAcceptedTargetPosition: RadiusTabDropPosition = .after
  private var placeholderSide: RadiusTabSourceGroupPlaceholderSide?
  private let policy: RadiusTabInteractionPolicy

  public init(policy: RadiusTabInteractionPolicy = .radius) {
    self.policy = policy
  }

  public mutating func begin(
    source: RadiusTabPresentationItem,
    draggedTabIds: [Int],
    state: RadiusNativeBrowserShellState,
    point: CGPoint
  ) {
    self.draggedTabIds = draggedTabIds
    sourceGroupId = source.groupId
    sourcePinned = source.pinned
    beganWithEmptyPinnedSection = RadiusPinnedTabOrder.tiles(in: state).isEmpty
    emptyPinnedActivationBoundary = nil
    previousPoint = point
    lastAcceptedPoint = point
    lastAcceptedDirection = nil
    lastAcceptedMovement = .zero
    lastAcceptedTargetItemID = source.id
    lastAcceptedTargetPosition = .after
    memory = RadiusTabDragMemory()
    structuralProjectionRequired = false
    placeholderSide = nil

    let dragged = Set(draggedTabIds)
    let firstSourceIndex = state.tabs.firstIndex { dragged.contains($0.tabId) } ?? 0
    sourceOrderIndex = state.tabs[..<firstSourceIndex].filter { !dragged.contains($0.tabId) }.count

    if let groupId = source.groupId,
      let group = state.tabGroups.first(where: { $0.id == groupId })
    {
      let remainingBefore = group.tabIds.prefix { !dragged.contains($0) }.count
      placement =
        group.pinned
        ? .pinnedGroup(
          groupId: groupId, orderIndex: sourceOrderIndex ?? 0, tabIndex: remainingBefore)
        : .group(groupId: groupId, orderIndex: sourceOrderIndex ?? 0, tabIndex: remainingBefore)
      previewState = RadiusTabDragPreviewState(
        kind: .insideGroup,
        direction: .down,
        sourceGroupId: groupId,
        targetGroupId: groupId,
        targetGroupTabIndex: remainingBefore,
        targetOrderIndex: sourceOrderIndex ?? 0
      )
    } else if source.kind == .pinnedTab {
      let pinnedIndex = RadiusPinnedTabOrder.tiles(in: state).firstIndex { $0.contains(where: dragged.contains) }
      placement = .pinnedTab(index: pinnedIndex)
      previewState = RadiusTabDragPreviewState(
        kind: .outside,
        direction: .down,
        sourceGroupId: nil,
        targetGroupId: nil,
        targetGroupTabIndex: nil,
        targetOrderIndex: sourceOrderIndex ?? 0
      )
    } else {
      placement = .normal(orderIndex: sourceOrderIndex ?? 0)
      previewState = RadiusTabDragPreviewState(
        kind: .outside,
        direction: .down,
        sourceGroupId: nil,
        targetGroupId: nil,
        targetGroupTabIndex: nil,
        targetOrderIndex: sourceOrderIndex ?? 0
      )
    }
  }

  @discardableResult
  public mutating func update(
    point: CGPoint,
    draggedFrame: CGRect,
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem],
    projectsHeaderTop: CGFloat,
    projectsBoundaryMaxY: CGFloat,
    sidebarWidth: CGFloat,
    sidebarOriginX: CGFloat = 0,
    allowedCollapsedGroupIds: Set<String> = []
  ) -> RadiusTabDragPlacementDecision? {
    guard !draggedTabIds.isEmpty else { return nil }
    // Open the first tile's space before the pointer reaches the collapsed
    // section. Keep this boundary fixed when preview layout moves the header.
    if beganWithEmptyPinnedSection && emptyPinnedActivationBoundary == nil {
      emptyPinnedActivationBoundary = projectsHeaderTop + policy.emptyPinnedActivationInset
    }
    let pinnedSectionBoundary = emptyPinnedActivationBoundary ?? projectsHeaderTop
    let direction: RadiusTabDragDirection
    if point.y < previousPoint.y {
      direction = .up
    } else if point.y > previousPoint.y {
      direction = .down
    } else {
      direction = lastAcceptedDirection ?? previewState?.direction ?? .down
    }
    previousPoint = point

    let sidebarX = point.x - sidebarOriginX
    if sidebarX < -policy.tearOutDistance || sidebarX > sidebarWidth + policy.tearOutDistance {
      return accept(
        placement: .tearout,
        direction: direction,
        point: point,
        targetItemID: nil,
        targetPosition: .after
      )
    }

    // The pinned tiles sit above the scroll viewport. A clipped group can
    // overlap this band in window coordinates as the document scrolls.
    if point.y < pinnedSectionBoundary {
      memory = RadiusTabDragMemory()
      placeholderSide = nil
      return acceptPinnedTile(point: point, direction: direction, items: items)
    }

    let geometries = Self.groupGeometries(
      state: state,
      items: items
    )
    let center = draggedFrame.midY
    let currentGroupId = placement?.groupId
    let candidateGroup = Self.candidateGroup(
      center: center,
      pointY: point.y,
      projectsBoundaryMaxY: projectsBoundaryMaxY,
      geometries: geometries,
      allowedCollapsedGroupIds: allowedCollapsedGroupIds,
      policy: policy
    )

    if let currentGroupId,
      let current = geometries.first(where: { $0.group.id == currentGroupId })
    {
      let exitsTop = direction == .up && center < current.top + policy.groupTopExitCenterInset
      let exitsBottom =
        direction == .down && center > current.bottom + policy.groupBottomExitCenterOffset
      if !exitsTop && !exitsBottom {
        let retained =
          candidateGroup?.group.id == currentGroupId
          ? candidateGroup!
          : current
        return acceptGroup(
          retained, center: center, direction: direction, point: point, state: state)
      }

      memory.lastExitedGroupId = currentGroupId
      memory.lastExitedGroupDirection = exitsTop ? .up : .down
      let nextGroup =
        Self.candidateGroup(
          center: center,
          pointY: point.y,
          projectsBoundaryMaxY: projectsBoundaryMaxY,
          geometries: geometries.filter { $0.group.id != currentGroupId },
          allowedCollapsedGroupIds: allowedCollapsedGroupIds,
          policy: policy
        )
      let fullyCleared = exitsTop ? draggedFrame.maxY <= current.top : draggedFrame.minY >= current.bottom
      // Keep the neutral preview while the ghost still overlaps its source
      // group. Coalesced pointer events can clear that band in one step; do
      // not require another mouseDragged event to admit the destination.
      if fullyCleared, let nextGroup {
        return acceptGroup(nextGroup, center: center, direction: direction, point: point, state: state)
      }
      return acceptOutside(
        point: point,
        center: center,
        direction: direction,
        state: state,
        items: items,
        exitingGroupId: nextGroup == nil ? currentGroupId : nil
      )
    }

    if let exitedGroupId = memory.lastExitedGroupId,
      let exited = geometries.first(where: { $0.group.id == exitedGroupId }),
      let exitedDirection = memory.lastExitedGroupDirection
    {
      let reentered =
        exitedDirection == .up
        ? center >= exited.top + policy.groupTopReentryCenterInset && center <= exited.bottom
        : center <= exited.bottom - policy.groupBottomReentryCenterInset && center >= exited.top
      if candidateGroup?.group.id == exitedGroupId, reentered {
        memory = RadiusTabDragMemory()
        return acceptGroup(exited, center: center, direction: direction, point: point, state: state)
      }

      let fullyCleared =
        exitedDirection == .up
        ? draggedFrame.maxY <= exited.top
        : draggedFrame.minY >= exited.bottom
      if !fullyCleared {
        return acceptOutside(
          point: point,
          center: center,
          direction: direction,
          state: state,
          items: items
        )
      }
      memory = RadiusTabDragMemory()
    }

    if let candidateGroup {
      return acceptGroup(
        candidateGroup,
        center: center,
        direction: direction,
        point: point,
        state: state
      )
    }
    return acceptOutside(
      point: point,
      center: center,
      direction: direction,
      state: state,
      items: items
    )
  }

  /// Rebase content-relative hysteresis when scrolling, without manufacturing
  /// mouse movement. Pinned tiles/tearout live outside the scrolling document.
  public mutating func scrollContentMoved(by delta: CGPoint) {
    guard let placement else { return }
    switch placement {
    case .pinnedTab, .tearout: return
    default:
      previousPoint.x += delta.x; previousPoint.y += delta.y
      lastAcceptedPoint.x += delta.x; lastAcceptedPoint.y += delta.y
    }
  }

  public mutating func reset() {
    placement = nil
    previewState = nil
    memory = RadiusTabDragMemory()
    structuralProjectionRequired = false
    draggedTabIds = []
    sourceGroupId = nil
    sourceOrderIndex = nil
    sourcePinned = false
    beganWithEmptyPinnedSection = false
    emptyPinnedActivationBoundary = nil
    previousPoint = .zero
    lastAcceptedPoint = .zero
    lastAcceptedDirection = nil
    lastAcceptedMovement = .zero
    lastAcceptedTargetItemID = nil
    lastAcceptedTargetPosition = .after
    placeholderSide = nil
  }

  private mutating func acceptGroup(
    _ geometry: RadiusTabDragGroupGeometry,
    center: CGFloat,
    direction: RadiusTabDragDirection,
    point: CGPoint,
    state: RadiusNativeBrowserShellState
  ) -> RadiusTabDragPlacementDecision {
    let remainingMembers = geometry.group.tabIds.filter { !draggedTabIds.contains($0) }
    let memberRows = geometry.memberRows.filter { row in
      Set(row.tabIds).isDisjoint(with: Set(draggedTabIds))
    }
    let tabIndex = min(
      remainingMembers.count,
      memberRows.reduce(0) { count, row in
        center > row.frame.midY
          ? count + row.tabIds.filter { !draggedTabIds.contains($0) }.count
          : count
      })
    let orderIndex = Self.groupOrderIndex(
      group: geometry.group,
      tabIndex: tabIndex,
      draggedTabIds: draggedTabIds,
      state: state
    )
    let next: RadiusTabDragPlacement =
      geometry.group.pinned
      ? .pinnedGroup(groupId: geometry.group.id, orderIndex: orderIndex, tabIndex: tabIndex)
      : .group(groupId: geometry.group.id, orderIndex: orderIndex, tabIndex: tabIndex)
    let targetRow = memberRows[safe: tabIndex] ?? memberRows.last ?? geometry.header
    let targetPosition: RadiusTabDropPosition = tabIndex >= memberRows.count ? .after : .before
    memory = RadiusTabDragMemory()
    placeholderSide = nil
    return accept(
      placement: next,
      direction: direction,
      point: point,
      targetItemID: targetRow.id,
      targetPosition: targetPosition
    )
  }

  private mutating func acceptPinnedTile(
    point: CGPoint,
    direction: RadiusTabDragDirection,
    items: [RadiusTabPresentationItem]
  ) -> RadiusTabDragPlacementDecision {
    let pinnedRows =
      items
      .filter { $0.kind == .pinnedTab && Set($0.tabIds).isDisjoint(with: Set(draggedTabIds)) }
      .sorted {
        abs($0.frame.minY - $1.frame.minY) < 0.5
          ? $0.frame.minX < $1.frame.minX
          : $0.frame.minY < $1.frame.minY
      }
    let nearest = pinnedRows.min {
      // Row widths differ when the last row is partial. Choose the row
      // vertically first: a pointer inside a wide last-row tile must not
      // target a narrow tile above it just because that center is closer.
      let firstRowDistance = abs($0.frame.midY - point.y)
      let secondRowDistance = abs($1.frame.midY - point.y)
      if firstRowDistance != secondRowDistance { return firstRowDistance < secondRowDistance }
      return abs($0.frame.midX - point.x) < abs($1.frame.midX - point.x)
    }
    let baseIndex =
      nearest.flatMap { target in pinnedRows.firstIndex(where: { $0.id == target.id }) }
      ?? pinnedRows.count
    let after = nearest.map { point.x > $0.frame.midX } ?? true
    return accept(
      placement: .pinnedTab(index: min(pinnedRows.count, baseIndex + (after ? 1 : 0))),
      direction: direction,
      point: point,
      targetItemID: nearest?.id,
      targetPosition: after ? .after : .before,
      previewKind: .outside
    )
  }

  private mutating func acceptOutside(
    point: CGPoint,
    center: CGFloat,
    direction: RadiusTabDragDirection,
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem],
    exitingGroupId: String? = nil
  ) -> RadiusTabDragPlacementDecision {
    let normal = Self.normalPlacement(
      center: center,
      draggedTabIds: draggedTabIds,
      state: state,
      items: items
    )
    if sourceGroupId != nil, let sourceOrderIndex {
      if normal.orderIndex < sourceOrderIndex {
        placeholderSide = .afterDraggedTab
      } else if normal.orderIndex > sourceOrderIndex {
        placeholderSide = .beforeDraggedTab
      } else if placeholderSide == nil {
        placeholderSide = direction == .up ? .afterDraggedTab : .beforeDraggedTab
      }
    } else {
      placeholderSide = nil
    }
    return accept(
      placement: .normal(orderIndex: normal.orderIndex),
      direction: direction,
      point: point,
      targetItemID: normal.target?.id,
      targetPosition: normal.position,
      previewKind: exitingGroupId == nil ? .outside : .exitingGroup,
      previewTargetGroupId: exitingGroupId
    )
  }

  private mutating func accept(
    placement nextPlacement: RadiusTabDragPlacement,
    direction: RadiusTabDragDirection,
    point: CGPoint,
    targetItemID: String?,
    targetPosition: RadiusTabDropPosition,
    previewKind: RadiusTabDragPreviewKind? = nil,
    previewTargetGroupId: String? = nil
  ) -> RadiusTabDragPlacementDecision {
    var acceptedPlacement = nextPlacement
    var acceptedTargetItemID = targetItemID
    var acceptedTargetPosition = targetPosition
    let movement = CGPoint(x: point.x - lastAcceptedPoint.x, y: point.y - lastAcceptedPoint.y)
    if let current = placement,
      Self.isSameReorderDomain(current, nextPlacement),
      current != nextPlacement
    {
      let delta = movement.y
      let nextDirection: RadiusTabDragDirection = delta < 0 ? .up : .down
      let isPinned: Bool
      if case .pinnedTab = current { isPinned = true } else { isPinned = false }
      let reversing = isPinned
        ? movement.x * lastAcceptedMovement.x + movement.y * lastAcceptedMovement.y < 0
        : lastAcceptedDirection != nil && lastAcceptedDirection != nextDirection
      let threshold =
        reversing
        ? policy.reverseHysteresisDistance
        : policy.reorderAdvanceDistance
      if (isPinned ? hypot(movement.x, movement.y) : abs(delta)) < threshold {
        acceptedPlacement = current
        acceptedTargetItemID = lastAcceptedTargetItemID
        acceptedTargetPosition = lastAcceptedTargetPosition
      }
    }

    if placement != acceptedPlacement {
      lastAcceptedPoint = point
      lastAcceptedDirection = direction
      lastAcceptedMovement = movement
    }
    lastAcceptedTargetItemID = acceptedTargetItemID
    lastAcceptedTargetPosition = acceptedTargetPosition
    placement = acceptedPlacement
    let targetGroupId = acceptedPlacement.groupId
    let targetOrderIndex = acceptedPlacement.orderIndex ?? sourceOrderIndex ?? 0
    let resolvedPreviewKind = previewKind ?? (targetGroupId == nil ? .outside : .insideGroup)
    let resolvedPreviewGroupId = previewTargetGroupId ?? targetGroupId
    previewState = RadiusTabDragPreviewState(
      kind: resolvedPreviewKind,
      direction: direction,
      sourceGroupId: sourceGroupId,
      targetGroupId: resolvedPreviewGroupId,
      targetGroupTabIndex: resolvedPreviewKind == .insideGroup
        ? acceptedPlacement.groupTabIndex
        : nil,
      targetOrderIndex: targetOrderIndex
    )
    let targetPinned: Bool
    switch acceptedPlacement {
    case .pinnedTab, .pinnedGroup:
      targetPinned = true
    case .group, .normal, .tearout:
      targetPinned = false
    }
    if targetGroupId != sourceGroupId || targetPinned != sourcePinned {
      structuralProjectionRequired = true
    }
    return RadiusTabDragPlacementDecision(
      placement: acceptedPlacement,
      previewState: previewState!,
      memory: memory,
      sourceGroupPlaceholderSide: placeholderSide,
      sourceOrderIndex: sourceOrderIndex,
      structuralProjectionRequired: structuralProjectionRequired,
      targetItemID: acceptedTargetItemID,
      targetPosition: acceptedTargetPosition
    )
  }

  private static func isSameReorderDomain(
    _ left: RadiusTabDragPlacement,
    _ right: RadiusTabDragPlacement
  ) -> Bool {
    switch (left, right) {
    case (.normal, .normal), (.pinnedTab, .pinnedTab):
      return true
    case (.group(let leftID, _, _), .group(let rightID, _, _)),
      (.pinnedGroup(let leftID, _, _), .pinnedGroup(let rightID, _, _)):
      return leftID == rightID
    default:
      return false
    }
  }

  private static func groupGeometries(
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem]
  ) -> [RadiusTabDragGroupGeometry] {
    state.tabGroups.compactMap { group in
      guard
        let header = items.first(where: {
          $0.kind == .groupHeader && $0.groupId == group.id
        })
      else { return nil }
      let members =
        items
        .filter { $0.kind == .tab && $0.groupId == group.id }
        .sorted { $0.frame.minY < $1.frame.minY }
      let visualBottom = members.last?.frame.maxY ?? header.frame.maxY
      let bottomPadding = CGFloat(RadiusNativeTabMetrics.radiusDefaults
        .groupSurfaceBottomPadding(collapsed: header.collapsed))
      return RadiusTabDragGroupGeometry(
        group: group,
        header: header,
        memberRows: members,
        top: header.frame.minY,
        bottom: visualBottom + (members.isEmpty ? 0 : bottomPadding)
      )
    }
  }

  private static func candidateGroup(
    center: CGFloat,
    pointY: CGFloat,
    projectsBoundaryMaxY: CGFloat,
    geometries: [RadiusTabDragGroupGeometry],
    allowedCollapsedGroupIds: Set<String>,
    policy: RadiusTabInteractionPolicy
  ) -> RadiusTabDragGroupGeometry? {
    let wantsPinnedGroup = pointY < projectsBoundaryMaxY
    return geometries.filter { geometry in
      guard !geometry.group.collapsed || allowedCollapsedGroupIds.contains(geometry.group.id) else {
        return false
      }
      guard geometry.group.pinned == wantsPinnedGroup else { return false }
      return center >= geometry.top + policy.groupTopEntryCenterInset
        && center <= geometry.bottom - policy.groupBottomEntryCenterInset
    }.min { left, right in
      let leftContains = center >= left.top && center <= left.bottom
      let rightContains = center >= right.top && center <= right.bottom
      if leftContains != rightContains { return leftContains }
      return abs(center - (left.top + left.bottom) / 2)
        < abs(center - (right.top + right.bottom) / 2)
    }
  }

  private static func groupOrderIndex(
    group: RadiusNativeTabGroup,
    tabIndex: Int,
    draggedTabIds: [Int],
    state: RadiusNativeBrowserShellState
  ) -> Int {
    let dragged = Set(draggedTabIds)
    let remainingTabs = state.tabs.map(\.tabId).filter { !dragged.contains($0) }
    let remainingMembers = group.tabIds.filter { !dragged.contains($0) }
    if remainingMembers.indices.contains(tabIndex),
      let index = remainingTabs.firstIndex(of: remainingMembers[tabIndex])
    {
      return index
    }
    if let last = remainingMembers.last,
      let index = remainingTabs.firstIndex(of: last)
    {
      return index + 1
    }
    if let nativeIndex = group.nativeOrderIndex {
      return state.tabs.prefix(max(0, nativeIndex)).filter { !dragged.contains($0.tabId) }.count
    }
    return min(remainingTabs.count, max(0, group.emptyGroupOrderIndex ?? remainingTabs.count))
  }

  private static func normalPlacement(
    center: CGFloat,
    draggedTabIds: [Int],
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem]
  ) -> (orderIndex: Int, target: RadiusTabPresentationItem?, position: RadiusTabDropPosition) {
    let dragged = Set(draggedTabIds)
    let remainingTabIds = state.tabs.map(\.tabId).filter { !dragged.contains($0) }
    let groupById = Dictionary(uniqueKeysWithValues: state.tabGroups.map { ($0.id, $0) })
    var visitedGroups = Set<String>()
    var blocks: [(frame: CGRect, tabIds: [Int], target: RadiusTabPresentationItem)] = []
    for item in items.sorted(by: { $0.frame.minY < $1.frame.minY }) {
      guard !item.pinned else { continue }
      if let groupId = item.groupId {
        guard item.kind == .groupHeader,
          visitedGroups.insert(groupId).inserted,
          let group = groupById[groupId],
          !group.pinned
        else { continue }
        let rows = items.filter { $0.groupId == groupId && $0.kind != .groupSpacer }
        let frame = rows.dropFirst().reduce(rows.first?.frame ?? item.frame) { $0.union($1.frame) }
        blocks.append((frame, group.tabIds.filter { !dragged.contains($0) }, item))
      } else if item.kind == .tab && Set(item.tabIds).isDisjoint(with: dragged) {
        blocks.append((item.frame, item.tabIds, item))
      }
    }
    guard !blocks.isEmpty else { return (0, nil, .after) }
    let target = blocks.min { abs(center - $0.frame.midY) < abs(center - $1.frame.midY) }!
    let after = center > target.frame.midY
    let targetIndices = target.tabIds.compactMap { remainingTabIds.firstIndex(of: $0) }
    let orderIndex: Int
    if after {
      orderIndex = (targetIndices.max() ?? remainingTabIds.count - 1) + 1
    } else {
      orderIndex =
        targetIndices.min()
        ?? groupById[target.target.groupId ?? ""]?.nativeOrderIndex.map { nativeIndex in
          state.tabs.prefix(max(0, nativeIndex)).filter { !dragged.contains($0.tabId) }.count
        }
        ?? min(remainingTabIds.count, max(0, groupById[target.target.groupId ?? ""]?.emptyGroupOrderIndex ?? 0))
    }
    return (
      min(remainingTabIds.count, max(0, orderIndex)),
      target.target,
      after ? .after : .before
    )
  }
}

public struct RadiusTabDragProjectedScene: Equatable, Sendable {
  public let state: RadiusNativeBrowserShellState
  public let scene: RadiusSidebarScene
  public let ghostItem: RadiusTabPresentationItem
  public let ghostRowID: String?
  public let visibleGroupBackgroundId: String?
  public let suppressedGroupBackgroundId: String?
  public let previewEmptyGroupIds: Set<String>
}

public struct RadiusGroupDragProjectedScene: Equatable, Sendable {
  public let state: RadiusNativeBrowserShellState
  public let scene: RadiusSidebarScene
  public let sourceHeaderID: String
}

public enum RadiusTabDragSceneProjector {
  public static func project(
    state: RadiusNativeBrowserShellState,
    presentation: RadiusTabDragPresentation,
    source: RadiusTabPresentationItem,
    decision: RadiusTabDragPlacementDecision,
    style: RadiusNativeTabStyle = .radius
  ) -> RadiusTabDragProjectedScene {
    let draggedIds = presentation.draggedTabIds
    let dragged = Set(draggedIds)
    let targetGroupId = decision.placement.groupId
    let targetPinned: Bool
    switch decision.placement {
    case .pinnedTab, .pinnedGroup:
      targetPinned = true
    case .group, .normal, .tearout:
      targetPinned = false
    }

    let sourceEmptyGroupOrderIndex: Int? = {
      guard source.groupId != nil else { return nil }
      guard case .normal(let targetOrderIndex) = decision.placement else {
        return decision.sourceOrderIndex
      }
      guard targetOrderIndex == decision.sourceOrderIndex else {
        return decision.sourceOrderIndex
      }
      switch decision.sourceGroupPlaceholderSide {
      case .beforeDraggedTab:
        return targetOrderIndex
      case .afterDraggedTab:
        // Empty-group positions are expressed in presentation slots. The
        // dragged leaf/slot occupies exactly one slot even when its source was
        // a split row, so +1 puts the vacancy immediately after the ghost.
        return targetOrderIndex + 1
      case nil:
        return decision.sourceOrderIndex
      }
    }()

    let projectedGroups = state.tabGroups.map { group -> RadiusNativeTabGroup in
      var tabIds = group.tabIds.filter { !dragged.contains($0) }
      var collapsed = group.collapsed
      if group.id == targetGroupId {
        let index = min(tabIds.count, max(0, decision.placement.groupTabIndex ?? tabIds.count))
        tabIds.insert(contentsOf: draggedIds, at: index)
        collapsed = false
      } else if group.id == source.groupId, tabIds.isEmpty {
        // A source vacancy is always rendered open while it participates in
        // direct manipulation, even if the committed group was collapsed.
        collapsed = false
      }
      return RadiusNativeTabGroup(
        id: group.id,
        name: group.name,
        tabIds: tabIds,
        collapsed: collapsed,
        color: group.color,
        pinned: group.pinned,
        kind: group.kind,
        managed: group.managed,
        projectId: group.projectId,
        workspaceKind: group.workspaceKind,
        emptyGroupOrderIndex: group.id == source.groupId && tabIds.isEmpty
          ? sourceEmptyGroupOrderIndex
          : group.emptyGroupOrderIndex,
        nativeOrderIndex: group.id == source.groupId && tabIds.isEmpty ? nil : group.nativeOrderIndex,
        nameLoading: group.nameLoading,
        nameGeneration: group.nameGeneration
      )
    }.filter { group in
      !group.tabIds.isEmpty || group.kind == "project-chat"
        || (group.id == source.groupId && group.id != targetGroupId)
    }

    let previewEmptyGroupIds = Set(
      projectedGroups.compactMap { group in
        group.id == source.groupId && group.tabIds.isEmpty && group.id != targetGroupId
          ? group.id
          : nil
      })

    let movingTabs = state.tabs.filter { dragged.contains($0.tabId) }.map { tab in
      RadiusNativeTab(
        tabId: tab.tabId,
        title: tab.title,
        url: tab.url,
        active: tab.active,
        pinned: targetPinned,
        loading: tab.loading,
        audible: tab.audible,
        muted: tab.muted,
        favicons: tab.favicons
      )
    }
    var projectedTabs = state.tabs.filter { !dragged.contains($0.tabId) }
    let insertionIndex: Int
    switch decision.placement {
    case .pinnedTab(let index):
      let tiles = RadiusPinnedTabOrder.tiles(in: state, excluding: dragged)
      if let index, tiles.indices.contains(index), let first = tiles[index].first,
        let position = projectedTabs.firstIndex(where: { $0.tabId == first }) {
        insertionIndex = position
      } else if let last = tiles.last?.last,
        let position = projectedTabs.firstIndex(where: { $0.tabId == last }) {
        insertionIndex = position + 1
      } else {
        insertionIndex = 0
      }
    case .group(_, let orderIndex, _),
      .normal(let orderIndex),
      .pinnedGroup(_, let orderIndex, _):
      insertionIndex = min(projectedTabs.count, max(0, orderIndex))
    case .tearout:
      insertionIndex = min(projectedTabs.count, max(0, decision.previewState.targetOrderIndex))
    }
    projectedTabs.insert(contentsOf: movingTabs, at: insertionIndex)

    let splitLayout =
      presentation.hiddenSegmentID == nil
      ? state.splitLayout
      : state.splitLayout.removing(tabIds: dragged)
    let projectedState = RadiusNativeBrowserShellState(
      protocolVersion: state.protocolVersion,
      revision: state.revision,
      nativeRevision: state.nativeRevision,
      nativeLayoutRevision: state.nativeLayoutRevision,
      shellId: state.shellId,
      profileName: state.profileName,
      spaces: state.spaces,
      spaceSwipeHaptics: state.spaceSwipeHaptics,
      sidebarOnRight: state.sidebarOnRight,
      stackSplitTabFavicons: state.stackSplitTabFavicons,
      accentColor: state.accentColor,
      dark: state.dark,
      sidebarCollapsed: state.sidebarCollapsed,
      activeTabId: state.activeTabId,
      sidebarWidth: state.sidebarWidth,
      sidebarMinimumWidth: state.sidebarMinimumWidth,
      contentFullscreen: state.contentFullscreen,
      singlePaneLayout: state.singlePaneLayout,
      splitPaneToolbars: state.splitPaneToolbars,
      focusedSplitPaneToolbar: state.focusedSplitPaneToolbar,
      addressBarPresentation: state.addressBarPresentation,
      nativeSplitControlEnabled: state.nativeSplitControlEnabled,
      projectsCollapsed: state.projectsCollapsed,
      tabs: projectedTabs,
      tabGroups: projectedGroups,
      tabSections: state.tabSections,
      splitLayout: splitLayout
    )
    let scene = RadiusSidebarSceneBuilder.build(
      state: projectedState,
      style: style,
      previewEmptyGroupIds: previewEmptyGroupIds
    )
    let projectedRows = scene.pinnedRows + scene.rows
    let ghostRow =
      projectedRows.first { row in
        let rowIds = Set(row.tabIds)
        return (row.kind == .tab || row.kind == .pinnedTab) && !rowIds.isEmpty
          && dragged.isSubset(of: rowIds)
      }
      ?? projectedRows.first { row in
        (row.kind == .tab || row.kind == .pinnedTab) && !Set(row.tabIds).isDisjoint(with: dragged)
          && row.id != source.id
      }
    let ghostFrame = ghostRow?.frame ?? presentation.sourceFrame
    let ghostKind: RadiusTabPresentationKind =
      decision.placement.previewShape == .pinned
      ? .pinnedTab
      : .tab
    let ghostItem = RadiusTabPresentationItem(
      id: presentation.ghostItem.id,
      kind: ghostKind,
      tabIds: draggedIds,
      groupId: targetGroupId,
      title: ghostRow?.title ?? presentation.ghostItem.title,
      active: presentation.ghostItem.active,
      pinned: targetPinned,
      collapsed: false,
      // Match the destination row as well as its frame: pinned splits use one
      // collection glyph, while normal/grouped splits expose every pane. The
      // lift-time contents have the wrong shape after crossing this boundary.
      segments: ghostRow?.segments ?? presentation.ghostItem.segments,
      frame: ghostFrame
    )
    return RadiusTabDragProjectedScene(
      state: projectedState,
      scene: scene,
      ghostItem: ghostItem,
      ghostRowID: ghostRow?.id,
      visibleGroupBackgroundId: targetGroupId,
      suppressedGroupBackgroundId: targetGroupId == source.groupId ? nil : source.groupId,
      previewEmptyGroupIds: previewEmptyGroupIds
    )
  }
}

public enum RadiusGroupDragSceneProjector {
  public static func project(
    state: RadiusNativeBrowserShellState,
    groupId: String,
    drop: RadiusResolvedGroupDrop,
    style: RadiusNativeTabStyle = .radius
  ) -> RadiusGroupDragProjectedScene? {
    guard let sourceGroup = state.tabGroups.first(where: { $0.id == groupId }) else {
      return nil
    }
    let movingIds = Set(sourceGroup.tabIds)
    let movingTabs = state.tabs.filter { movingIds.contains($0.tabId) }.map { tab in
      RadiusNativeTab(
        tabId: tab.tabId,
        title: tab.title,
        url: tab.url,
        active: tab.active,
        pinned: drop.targetPinned,
        loading: tab.loading,
        audible: tab.audible,
        muted: tab.muted,
        favicons: tab.favicons
      )
    }
    var projectedTabs = state.tabs.filter { !movingIds.contains($0.tabId) }
    projectedTabs.insert(
      contentsOf: movingTabs,
      at: min(projectedTabs.count, max(0, drop.index))
    )

    let projectedSource = RadiusNativeTabGroup(
      id: sourceGroup.id,
      name: sourceGroup.name,
      tabIds: sourceGroup.tabIds,
      collapsed: sourceGroup.collapsed,
      color: sourceGroup.color,
      pinned: drop.targetPinned,
      kind: sourceGroup.kind,
      managed: sourceGroup.managed,
      projectId: sourceGroup.projectId,
      workspaceKind: sourceGroup.workspaceKind,
      emptyGroupOrderIndex: sourceGroup.tabIds.isEmpty
        ? drop.index : sourceGroup.emptyGroupOrderIndex,
      nativeOrderIndex: drop.index,
      nameLoading: sourceGroup.nameLoading,
      nameGeneration: sourceGroup.nameGeneration
    )
    var projectedGroups = state.tabGroups.filter { $0.id != groupId }
    let sameSectionIndices = projectedGroups.indices.filter {
      projectedGroups[$0].pinned == drop.targetPinned
    }
    let insertionIndex: Int
    if sameSectionIndices.indices.contains(drop.targetSectionIndex) {
      insertionIndex = sameSectionIndices[drop.targetSectionIndex]
    } else if let last = sameSectionIndices.last {
      insertionIndex = last + 1
    } else if drop.targetPinned {
      insertionIndex = projectedGroups.firstIndex(where: { !$0.pinned }) ?? projectedGroups.count
    } else {
      insertionIndex = projectedGroups.count
    }
    projectedGroups.insert(
      projectedSource,
      at: min(projectedGroups.count, max(0, insertionIndex))
    )

    let projectedState = RadiusNativeBrowserShellState(
      protocolVersion: state.protocolVersion,
      revision: state.revision,
      nativeRevision: state.nativeRevision,
      nativeLayoutRevision: state.nativeLayoutRevision,
      shellId: state.shellId,
      profileName: state.profileName,
      spaces: state.spaces,
      spaceSwipeHaptics: state.spaceSwipeHaptics,
      sidebarOnRight: state.sidebarOnRight,
      stackSplitTabFavicons: state.stackSplitTabFavicons,
      accentColor: state.accentColor,
      dark: state.dark,
      sidebarCollapsed: state.sidebarCollapsed,
      activeTabId: state.activeTabId,
      sidebarWidth: state.sidebarWidth,
      sidebarMinimumWidth: state.sidebarMinimumWidth,
      contentFullscreen: state.contentFullscreen,
      singlePaneLayout: state.singlePaneLayout,
      splitPaneToolbars: state.splitPaneToolbars,
      focusedSplitPaneToolbar: state.focusedSplitPaneToolbar,
      addressBarPresentation: state.addressBarPresentation,
      nativeSplitControlEnabled: state.nativeSplitControlEnabled,
      projectsCollapsed: state.projectsCollapsed,
      tabs: projectedTabs,
      tabGroups: projectedGroups,
      tabSections: state.tabSections,
      splitLayout: state.splitLayout
    )
    return RadiusGroupDragProjectedScene(
      state: projectedState,
      scene: RadiusSidebarSceneBuilder.build(state: projectedState, style: style),
      sourceHeaderID: "group:\(groupId)"
    )
  }
}

extension RadiusTabDragPlacementDecision {
  public func resolvedDrop(
    source: RadiusTabPresentationItem,
    state: RadiusNativeBrowserShellState,
    items: [RadiusTabPresentationItem]
  ) -> RadiusResolvedTabDrop? {
    guard placement != .tearout else { return nil }
    let moving = Set(source.tabIds)
    let target =
      targetItemID.flatMap { id in items.first(where: { $0.id == id }) }
      ?? items.first(where: { !Set($0.tabIds).isDisjoint(with: moving) })
      ?? source
    let targetPinned: Bool
    let targetPinnedIndex: Int?
    switch placement {
    case .pinnedTab(let index):
      targetPinned = true
      targetPinnedIndex = index
    case .pinnedGroup:
      targetPinned = true
      targetPinnedIndex = nil
    case .group, .normal, .tearout:
      targetPinned = false
      targetPinnedIndex = nil
    }
    return RadiusResolvedTabDrop(
      targetItem: target,
      index: placement.orderIndex ?? previewState.targetOrderIndex,
      targetGroupId: placement.groupId,
      targetGroupTabIndex: placement.groupTabIndex,
      targetPinned: targetPinned,
      targetPinnedIndex: targetPinnedIndex,
      targetPosition: targetPosition
    )
  }
}

extension RadiusNativeTabLayout {
  fileprivate func removing(tabIds: Set<Int>) -> RadiusNativeTabLayout {
    let slots = slots.compactMap { slot -> RadiusNativeTabSlot? in
      guard let root = slot.root.removing(tabIds: tabIds) else { return nil }
      return RadiusNativeTabSlot(id: slot.id, root: root)
    }
    return RadiusNativeTabLayout(
      slots: slots,
      activeSlotId: activeSlotId,
      focusedCellId: focusedCellId
    )
  }
}

extension RadiusNativeTabSlotNode {
  fileprivate func removing(tabIds: Set<Int>) -> RadiusNativeTabSlotNode? {
    switch self {
    case .leaf(_, let tabId):
      return tabIds.contains(tabId) ? nil : self
    case .split(let id, let axis, let children, let sizes):
      let remaining = children.compactMap { $0.removing(tabIds: tabIds) }
      if remaining.isEmpty { return nil }
      if remaining.count == 1 { return remaining[0] }
      return .split(id: id, axis: axis, children: remaining, sizes: sizes)
    }
  }
}

extension Array {
  fileprivate subscript(safe index: Index) -> Element? {
    indices.contains(index) ? self[index] : nil
  }
}
