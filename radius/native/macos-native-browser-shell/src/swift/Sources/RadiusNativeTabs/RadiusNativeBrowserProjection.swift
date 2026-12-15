import Foundation
import RadiusBrowserBridge

public enum RadiusNativeBrowserBindingError: Error, Equatable {
  case invalidPresentation(String)
  case stalePresentation
  case notAttached
  case stopped
  case commandFailed(UInt32)
  case tooManyCommands
}

/// Temporary input adapter for existing product presentation. Browser fields in
/// `shell` are NOT authority: tabs, selection, groups' membership and split
/// topology are replaced from the coherent engine observation. Product services
/// must explicitly bind native group tokens to their own project/workspace IDs.
/// Remove this adapter when product services expose feature-specific values.
public struct RadiusNativeBrowserProductPresentation: Sendable {
  public let shell: RadiusNativeBrowserShellState
  public let groupIDs: [NativeBrowserToken: String]

  public init(shell: RadiusNativeBrowserShellState, groupIDs: [NativeBrowserToken: String] = [:]) {
    self.shell = shell
    self.groupIDs = groupIDs
  }
}

/// Typed product handlers use this boundary to resolve AppKit view keys back to
/// native identities from the supplied shown observation, never a fresh layout.
public enum RadiusNativeBrowserPresentationIdentity {
  /// Legacy AppKit dictionaries use Swift String equality. A reversible ASCII
  /// view key prevents NFC/NFD native IDs from aliasing; it is not a browser ID.
  public static func layoutKey(for id: NativeBrowserLayoutID) -> String {
    "native-layout:" + Data(id.value.utf8).base64EncodedString()
  }

  public static func layoutID(for key: String, in shown: NativeBrowserWindowObservation) -> NativeBrowserLayoutID? {
    if let node = shown.layout.nodes.first(where: { layoutKey(for: $0.id) == key }) { return node.id }
    return shown.layout.slots.first(where: { layoutKey(for: $0.id) == key })?.id
  }
}

enum RadiusNativeBrowserProjection {
  static func viewKey(_ id: NativeBrowserLayoutID) -> String {
    RadiusNativeBrowserPresentationIdentity.layoutKey(for: id)
  }

  static func make(_ observation: NativeBrowserWindowObservation,
                   product: RadiusNativeBrowserProductPresentation,
                   revision: Int) throws -> RadiusNativeBrowserShellState {
    try Task.checkCancellation()
    guard revision > 0,
      let modelRevision = Int(exactly: observation.snapshot.modelRevision),
      let layoutRevision = Int(exactly: observation.snapshot.layoutRevision)
    else { throw RadiusNativeBrowserBindingError.invalidPresentation("Revision cannot be represented") }
    let base = product.shell
    guard !base.shellId.isEmpty else {
      throw RadiusNativeBrowserBindingError.invalidPresentation("Missing shell identity")
    }
    func unique<T, K: Hashable>(_ values: [T], key: (T) -> K) throws -> [K: T] {
      var result: [K: T] = [:]
      for value in values {
        guard result.updateValue(value, forKey: key(value)) == nil else {
          throw RadiusNativeBrowserBindingError.invalidPresentation("Duplicate product identity")
        }
      }
      return result
    }
    let annotations = try unique(base.tabs, key: { $0.tabId })
    let toolbarAnnotations = try unique(base.splitPaneToolbars, key: { $0.tabId })
    let navigation = observation.activeNavigation
    let tabs = observation.catalog.tabs.map { tab in
      let nav = navigation?.webContentsID == tab.webContentsID ? navigation : nil
      return RadiusNativeTab(tabId: Int(tab.webContentsID), title: tab.title,
        url: nav?.visibleURL ?? tab.url, active: tab.flags.contains(.active),
        pinned: tab.flags.contains(.pinned), loading: nav?.flags.contains(.loading) ?? tab.flags.contains(.loading),
        canGoBack: nav?.flags.contains(.backButtonEnabled) ?? false,
        canGoForward: nav?.flags.contains(.forwardButtonEnabled) ?? false,
        audible: tab.flags.contains(.audible), muted: tab.flags.contains(.muted),
        favicons: annotations[Int(tab.webContentsID)]?.favicons ?? [],
        faviconStatus: annotations[Int(tab.webContentsID)]?.faviconStatus,
        agentControlId: annotations[Int(tab.webContentsID)]?.agentControlId,
        chatInspectorAvailable: annotations[Int(tab.webContentsID)]?.chatInspectorAvailable,
        chatIndicators: annotations[Int(tab.webContentsID)]?.chatIndicators)
    }
    let tabByID = Dictionary(uniqueKeysWithValues: tabs.map { ($0.tabId, $0) })
    let groupAnnotations = try unique(base.tabGroups, key: { $0.id })
    var usedGroupIDs = Set<String>()
    let colors = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"]
    let members = Dictionary(grouping: observation.catalog.tabs.filter { $0.group != nil }, by: { $0.group! })
    var groups = try observation.catalog.groups.map { group in
      let id = product.groupIDs[group.id] ?? "native-group:\(group.id.high):\(group.id.low)"
      guard usedGroupIDs.insert(id).inserted, group.color < colors.count else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Ambiguous group identity or color")
      }
      let annotation = groupAnnotations[id]
      let children = members[group.id] ?? []
      return RadiusNativeTabGroup(id: id, name: group.title, tabIds: children.map { Int($0.webContentsID) },
        collapsed: group.collapsed, color: colors[Int(group.color)],
        // Group section pinning is persisted Radius policy, distinct from
        // Chromium's individual-tab pinned flag (grouped tabs are unpinned).
        pinned: annotation?.pinned == true,
        kind: annotation?.kind, managed: annotation?.managed ?? false, projectId: annotation?.projectId,
        workspaceKind: annotation?.workspaceKind, emptyGroupOrderIndex: annotation?.emptyGroupOrderIndex,
        nativeOrderIndex: annotation?.nativeOrderIndex,
        nameLoading: annotation?.nameLoading == true && annotation?.name == group.title,
        nameGeneration: annotation?.name == group.title ? annotation?.nameGeneration : nil)
    }
    // Product publications may trail a committed close. Membership is engine
    // authority: closed IDs cannot keep a group populated or reject a close.
    // A product group containing ANY still-live tab without a native binding
    // remains an error; do not hide a real identity mismatch.
    for group in base.tabGroups where !usedGroupIDs.contains(group.id) {
      guard group.tabIds.allSatisfy({ tabByID[$0] == nil }) else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Unbound product group: \(group.id)")
      }
      // Empty projects are product-owned. Ordinary browser groups disappear
      // with their last member; retaining one would invent Chromium state.
      guard group.tabIds.isEmpty || group.projectId != nil || group.managed ||
        group.kind == "project" || group.kind == "project-chat" else { continue }
      groups.append(.init(id: group.id, name: group.name, tabIds: [],
        collapsed: group.collapsed, color: group.color, pinned: group.pinned,
        kind: group.kind, managed: group.managed, projectId: group.projectId,
        workspaceKind: group.workspaceKind, emptyGroupOrderIndex: group.emptyGroupOrderIndex,
        nativeOrderIndex: group.nativeOrderIndex))
    }

    // Pinned headers are an application section, including preserved empty
    // folders that have no Chromium collection. Keep their native-metadata
    // presentation order instead of always appending empties after live groups.
    let headerOrder = Dictionary(uniqueKeysWithValues: base.tabGroups.enumerated().map { ($0.element.id, $0.offset) })
    groups = groups.enumerated().sorted { left, right in
      if left.element.pinned != right.element.pinned { return left.element.pinned }
      if left.element.pinned {
        return (headerOrder[left.element.id] ?? (base.tabGroups.count + left.offset))
          < (headerOrder[right.element.id] ?? (base.tabGroups.count + right.offset))
      }
      return left.offset < right.offset
    }.map(\.element)

    let layout = observation.layout
    var built: [Int: RadiusNativeTabSlotNode] = [:]
    // Explicit postorder handles the native flat forest without assuming its
    // storage order, recursive decoding, or copying partial trees repeatedly.
    var stack = layout.slots.reversed().map { ($0.rootNodeIndex, false) }
    while let (index, visited) = stack.popLast() {
      try Task.checkCancellation()
      let node = layout.nodes[index]
      if !visited && node.kind != .leaf {
        stack.append((index, true))
        stack.append(contentsOf: node.children.reversed().map { ($0.nodeIndex, false) })
        continue
      }
      if let id = node.webContentsID {
        built[index] = .leaf(id: viewKey(node.id), tabId: Int(id))
      } else {
        let children = try node.children.map { child -> RadiusNativeTabSlotNode in
          guard let value = built.removeValue(forKey: child.nodeIndex) else {
            throw RadiusNativeBrowserBindingError.invalidPresentation("Missing native child")
          }
          return value
        }
        built[index] = .split(id: viewKey(node.id), axis: node.kind == .horizontal ? .horizontal : .vertical,
          children: children, sizes: node.children.first?.size == nil ? nil : node.children.compactMap(\.size))
      }
    }
    let slots = try layout.slots.map { slot -> RadiusNativeTabSlot in
      guard let root = built.removeValue(forKey: slot.rootNodeIndex) else {
        throw RadiusNativeBrowserBindingError.invalidPresentation("Missing native slot")
      }
      return .init(id: viewKey(slot.id), root: root)
    }
    let projectedLayout = RadiusNativeTabLayout(slots: slots,
      activeSlotId: layout.activeSlotIndex.map { viewKey(layout.slots[$0].id) },
      focusedCellId: layout.focusedNodeIndex.map { viewKey(layout.nodes[$0].id) })
    let activeID = observation.snapshot.activeWebContentsID > 0 ? Int(observation.snapshot.activeWebContentsID) : nil
    let activeSlot = layout.activeSlotIndex.map { slots[$0] }
    let single = (activeSlot?.root.tabIds.count ?? 0) == 1
    func address(_ tab: RadiusNativeTab, annotation: RadiusNativeAddressBarPresentation?) -> RadiusNativeAddressBarPresentation {
      // Decoration is valid only for this exact displayed URL and target. A
      // late product publication must not put an old title/progress on a new URL.
      let a = annotation?.tabId == tab.tabId && annotation?.url == tab.url ? annotation : nil
      return .init(tabId: tab.tabId, url: tab.url, displayTitle: a?.displayTitle,
        displaySubtitle: a?.displaySubtitle, displayPathLabel: a?.displayPathLabel,
        displayPathLabelTrailingSlash: a?.displayPathLabelTrailingSlash ?? false,
        loading: tab.loading, loadProgress: a?.loadProgress ?? (tab.loading ? 0 : 1),
        zoomPercent: a?.zoomPercent, zoomSequence: a?.zoomSequence, zoomCommand: a?.zoomCommand,
        zoomOccurredAtMs: a?.zoomOccurredAtMs)
    }
    let addressBar = activeID.flatMap { tabByID[$0] }.map { address($0, annotation: base.addressBarPresentation) } ?? .init()
    let toolbars = layout.nodes.compactMap { node -> RadiusNativeSplitPaneToolbar? in
      guard let id = node.webContentsID, let tab = tabByID[Int(id)] else { return nil }
      let a = toolbarAnnotations[tab.tabId] ?? RadiusNativeSplitPaneToolbar(
        cellId: viewKey(node.id), tabId: tab.tabId, addressBarPresentation: .init())
      return a.nativeProjection(revision: revision, cell: viewKey(node.id),
        address: address(tab, annotation: a.addressBarPresentation))
    }
    return .init(revision: revision, nativeRevision: modelRevision, nativeLayoutRevision: layoutRevision,
      shellId: base.shellId, profileName: base.profileName, spaces: base.spaces,
      spaceSwipeHaptics: base.spaceSwipeHaptics,
      sidebarOnRight: base.sidebarOnRight,
      stackSplitTabFavicons: base.stackSplitTabFavicons,
      spaceCreation: base.spaceCreation, spaceLook: base.spaceLook, accentColor: base.accentColor, dark: base.dark,
      sidebarCollapsed: base.sidebarCollapsed, activeTabId: activeID, sidebarWidth: base.sidebarWidth,
      sidebarMinimumWidth: base.sidebarMinimumWidth, contentFullscreen: base.contentFullscreen,
      contentFullscreenWebContentsId: base.contentFullscreenWebContentsId, browserContentHidden: base.browserContentHidden,
      singlePaneLayout: base.singlePaneLayout.nativeProjection(revision: revision, enabled: single, target: activeID),
      splitPaneToolbars: toolbars, addressBarPresentation: addressBar,
      nativeSplitControlEnabled: base.nativeSplitControlEnabled, projectsCollapsed: base.projectsCollapsed,
      downloadsPresentation: base.downloadsPresentation, updatePresentation: base.updatePresentation,
      bookmarkBar: base.bookmarkBar,
      tabs: tabs, tabGroups: groups, tabSections: base.tabSections, splitLayout: projectedLayout)
  }
}

private extension RadiusNativeSplitPaneToolbar {
  func nativeProjection(revision: Int, cell: String, address: RadiusNativeAddressBarPresentation) -> Self {
    .init(presentationRevision: revision, cellId: cell, tabId: tabId,
      bookmarksVisible: bookmarksVisible, viewportHostingEligible: viewportHostingEligible,
      addressBarPresentation: address, extensionToolbarVisible: extensionToolbarVisible,
      extensionActions: extensionActions, terminalActionVisible: terminalActionVisible,
      terminalActionEnabled: terminalActionEnabled, diffActionVisible: diffActionVisible,
      diffActionEnabled: diffActionEnabled, pwaInstallActionVisible: pwaInstallActionVisible,
      pwaInstallActionEnabled: pwaInstallActionEnabled, pwaInstallAppName: pwaInstallAppName,
      bookmarkActionVisible: bookmarkActionVisible, bookmarkActionEnabled: bookmarkActionEnabled,
      bookmarkActionBookmarked: bookmarkActionBookmarked, permissionPromptHost: permissionPromptHost,
      permissionPromptId: permissionPromptId, permissionPromptKind: permissionPromptKind,
      siteMenuVisible: siteMenuVisible, siteActionEnabled: siteActionEnabled, siteActionMenuOpen: siteActionMenuOpen,
      siteActionPrivateBrowsing: siteActionPrivateBrowsing, splitActionVisible: splitActionVisible,
      splitActionEnabled: splitActionEnabled, closeSplitVisible: closeSplitVisible, closeSplitEnabled: closeSplitEnabled,
      trailingExtensionActionCount: trailingExtensionActionCount,
      trailingTerminalActionVisible: trailingTerminalActionVisible, trailingDiffActionVisible: trailingDiffActionVisible,
      trailingCloseSplitVisible: trailingCloseSplitVisible)
  }
}

private extension RadiusNativeSinglePaneLayout {
  func nativeProjection(revision: Int, enabled: Bool, target: Int?) -> Self {
    // Target-specific decorations cannot follow selection onto another page.
    let a = targetWebContentsId == target ? self : Self()
    return .init(layoutRevision: revision, enabled: enabled, targetWebContentsId: target,
      bookmarksVisible: a.bookmarksVisible, extensionToolbarVisible: a.extensionToolbarVisible,
      extensionActions: a.extensionActions, terminalActionVisible: a.terminalActionVisible,
      terminalActionEnabled: a.terminalActionEnabled, diffActionVisible: a.diffActionVisible,
      diffActionEnabled: a.diffActionEnabled, pwaInstallActionVisible: a.pwaInstallActionVisible,
      pwaInstallActionEnabled: a.pwaInstallActionEnabled, pwaInstallAppName: a.pwaInstallAppName,
      bookmarkActionVisible: a.bookmarkActionVisible,
      bookmarkActionEnabled: a.bookmarkActionEnabled, bookmarkActionBookmarked: a.bookmarkActionBookmarked,
      permissionPromptHost: a.permissionPromptHost, permissionPromptId: a.permissionPromptId,
      permissionPromptKind: a.permissionPromptKind, siteMenuVisible: a.siteMenuVisible,
      siteActionEnabled: a.siteActionEnabled, siteActionMenuOpen: a.siteActionMenuOpen,
      siteActionPrivateBrowsing: a.siteActionPrivateBrowsing)
  }
}
