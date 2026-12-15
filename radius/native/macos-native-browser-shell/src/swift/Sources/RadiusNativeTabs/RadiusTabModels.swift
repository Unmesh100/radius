import AppKit
import Foundation

public enum RadiusNativeTabFaviconStatus: String, Codable, Sendable {
  case streaming, done
}

public struct RadiusNativeChatIndicators: Codable, Equatable, Sendable {
  public let worktree: Bool
  public let pullRequest: String?
  public let pullRequestState: String?
  public let pullRequestCount: Int
  public let tooltip: String
  public init(
    worktree: Bool, pullRequest: String? = nil, pullRequestState: String? = nil,
    pullRequestCount: Int = 0, tooltip: String = ""
  ) {
    self.worktree = worktree
    self.pullRequest = pullRequest
    self.pullRequestState = pullRequestState
    self.pullRequestCount = pullRequestCount
    self.tooltip = tooltip
  }
}

public struct RadiusNativeTab: Codable, Equatable, Identifiable, Sendable {
  public var id: Int { tabId }

  public let tabId: Int
  public let title: String
  public let url: String
  public let active: Bool
  public let pinned: Bool
  public let loading: Bool
  public let canGoBack: Bool
  public let canGoForward: Bool
  public let audible: Bool
  public let muted: Bool
  public let favicons: [String]
  public let agentControlId: String?
  public let faviconStatus: RadiusNativeTabFaviconStatus?
  public let chatInspectorAvailable: Bool?
  public let chatIndicators: RadiusNativeChatIndicators?

  public init(
    tabId: Int,
    title: String,
    url: String = "",
    active: Bool = false,
    pinned: Bool = false,
    loading: Bool = false,
    canGoBack: Bool = false,
    canGoForward: Bool = false,
    audible: Bool = false,
    muted: Bool = false,
    favicons: [String] = [],
    faviconStatus: RadiusNativeTabFaviconStatus? = nil,
    agentControlId: String? = nil,
    chatInspectorAvailable: Bool? = nil,
    chatIndicators: RadiusNativeChatIndicators? = nil
  ) {
    self.tabId = tabId
    self.title = title
    self.url = url
    self.active = active
    self.pinned = pinned
    self.loading = loading
    self.canGoBack = canGoBack
    self.canGoForward = canGoForward
    self.audible = audible
    self.muted = muted
    self.favicons = favicons
    self.faviconStatus = faviconStatus
    self.agentControlId = agentControlId
    self.chatInspectorAvailable = chatInspectorAvailable
    self.chatIndicators = chatIndicators
  }

  private enum CodingKeys: String, CodingKey {
    case tabId
    case title
    case url
    case active
    case pinned
    case loading
    case canGoBack
    case canGoForward
    case audible
    case muted
    case favicons
    case faviconStatus
    case agentControlId
    case chatInspectorAvailable
    case chatIndicators
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    tabId = try values.decode(Int.self, forKey: .tabId)
    title = try values.decodeIfPresent(String.self, forKey: .title) ?? "New Tab"
    url = try values.decodeIfPresent(String.self, forKey: .url) ?? ""
    active = try values.decodeIfPresent(Bool.self, forKey: .active) ?? false
    pinned = try values.decodeIfPresent(Bool.self, forKey: .pinned) ?? false
    loading = try values.decodeIfPresent(Bool.self, forKey: .loading) ?? false
    canGoBack = try values.decodeIfPresent(Bool.self, forKey: .canGoBack) ?? false
    canGoForward = try values.decodeIfPresent(Bool.self, forKey: .canGoForward) ?? false
    audible = try values.decodeIfPresent(Bool.self, forKey: .audible) ?? false
    muted = try values.decodeIfPresent(Bool.self, forKey: .muted) ?? false
    favicons = try values.decodeIfPresent([String].self, forKey: .favicons) ?? []
    agentControlId = try values.decodeIfPresent(String.self, forKey: .agentControlId)
    faviconStatus = try values.decodeIfPresent(RadiusNativeTabFaviconStatus.self, forKey: .faviconStatus)
    chatInspectorAvailable = try values.decodeIfPresent(Bool.self, forKey: .chatInspectorAvailable)
    chatIndicators = try values.decodeIfPresent(RadiusNativeChatIndicators.self, forKey: .chatIndicators)
  }
}

public struct RadiusNativeTabGroup: Codable, Equatable, Identifiable, Sendable {
  public let id: String
  public let name: String
  public let nameLoading: Bool
  public let nameGeneration: Int?
  public let tabIds: [Int]
  public let collapsed: Bool
  public let color: String?
  public let pinned: Bool
  public let kind: String?
  public let managed: Bool
  public let projectId: String?
  public let workspaceKind: String?
  public let emptyGroupOrderIndex: Int?
  public let nativeOrderIndex: Int?

  public init(
    id: String,
    name: String,
    tabIds: [Int],
    collapsed: Bool = false,
    color: String? = nil,
    pinned: Bool = false,
    kind: String? = nil,
    managed: Bool = false,
    projectId: String? = nil,
    workspaceKind: String? = nil,
    emptyGroupOrderIndex: Int? = nil,
    nativeOrderIndex: Int? = nil,
    nameLoading: Bool = false,
    nameGeneration: Int? = nil
  ) {
    self.id = id
    self.name = name
    self.nameLoading = nameLoading
    self.nameGeneration = nameGeneration
    self.tabIds = tabIds
    self.collapsed = collapsed
    self.color = color
    self.pinned = pinned
    self.kind = kind
    self.managed = managed
    self.projectId = projectId
    self.workspaceKind = workspaceKind
    self.emptyGroupOrderIndex = emptyGroupOrderIndex
    self.nativeOrderIndex = nativeOrderIndex
  }

  private enum CodingKeys: String, CodingKey {
    case id
    case name
    case nameLoading
    case nameGeneration
    case tabIds
    case collapsed
    case color
    case pinned
    case kind
    case managed
    case projectId
    case workspaceKind
    case emptyGroupOrderIndex
    case nativeOrderIndex
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    id = try values.decode(String.self, forKey: .id)
    name = try values.decodeIfPresent(String.self, forKey: .name) ?? "Tab Group"
    nameLoading = try values.decodeIfPresent(Bool.self, forKey: .nameLoading) ?? false
    nameGeneration = try values.decodeIfPresent(Int.self, forKey: .nameGeneration)
    tabIds = try values.decodeIfPresent([Int].self, forKey: .tabIds) ?? []
    collapsed = try values.decodeIfPresent(Bool.self, forKey: .collapsed) ?? false
    color = try values.decodeIfPresent(String.self, forKey: .color)
    pinned = try values.decodeIfPresent(Bool.self, forKey: .pinned) ?? false
    kind = try values.decodeIfPresent(String.self, forKey: .kind)
    managed = try values.decodeIfPresent(Bool.self, forKey: .managed) ?? false
    projectId = try values.decodeIfPresent(String.self, forKey: .projectId)
    workspaceKind = try values.decodeIfPresent(String.self, forKey: .workspaceKind)
    emptyGroupOrderIndex = try values.decodeIfPresent(Int.self, forKey: .emptyGroupOrderIndex)
    nativeOrderIndex = try values.decodeIfPresent(Int.self, forKey: .nativeOrderIndex)
  }
}

public struct RadiusNativeTabSection: Codable, Equatable, Identifiable, Sendable {
  public let id: String
  public let title: String
  public let groupIds: [String]
  public let rootPath: String
  public let collapsed: Bool

  public init(
    id: String,
    title: String,
    groupIds: [String],
    rootPath: String = "",
    collapsed: Bool = false
  ) {
    self.id = id
    self.title = title
    self.groupIds = groupIds
    self.rootPath = rootPath
    self.collapsed = collapsed
  }
}

public enum RadiusNativeSplitAxis: String, Codable, Sendable {
  case horizontal
  case vertical
}

public indirect enum RadiusNativeTabSlotNode: Codable, Equatable, Sendable {
  case leaf(id: String, tabId: Int)
  case split(
    id: String,
    axis: RadiusNativeSplitAxis,
    children: [RadiusNativeTabSlotNode],
    sizes: [Double]?
  )

  public var tabIds: [Int] {
    switch self {
    case .leaf(_, let tabId):
      return [tabId]
    case .split(_, _, let children, _):
      return children.flatMap(\.tabIds)
    }
  }

  private enum CodingKeys: String, CodingKey {
    case kind
    case id
    case tabId
    case axis
    case children
    case sizes
  }

  private enum Kind: String, Codable {
    case leaf
    case split
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    switch try values.decode(Kind.self, forKey: .kind) {
    case .leaf:
      self = .leaf(
        id: try values.decode(String.self, forKey: .id),
        tabId: try values.decode(Int.self, forKey: .tabId)
      )
    case .split:
      self = .split(
        id: try values.decode(String.self, forKey: .id),
        axis: try values.decode(RadiusNativeSplitAxis.self, forKey: .axis),
        children: try values.decode([RadiusNativeTabSlotNode].self, forKey: .children),
        sizes: try values.decodeIfPresent([Double].self, forKey: .sizes)
      )
    }
  }

  public func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .leaf(let id, let tabId):
      try values.encode(Kind.leaf, forKey: .kind)
      try values.encode(id, forKey: .id)
      try values.encode(tabId, forKey: .tabId)
    case .split(let id, let axis, let children, let sizes):
      try values.encode(Kind.split, forKey: .kind)
      try values.encode(id, forKey: .id)
      try values.encode(axis, forKey: .axis)
      try values.encode(children, forKey: .children)
      try values.encodeIfPresent(sizes, forKey: .sizes)
    }
  }
}

public struct RadiusNativeTabSlot: Codable, Equatable, Identifiable, Sendable {
  public let id: String
  public let root: RadiusNativeTabSlotNode

  public init(id: String, root: RadiusNativeTabSlotNode) {
    self.id = id
    self.root = root
  }
}

public struct RadiusNativeTabLayout: Codable, Equatable, Sendable {
  public let slots: [RadiusNativeTabSlot]
  public let activeSlotId: String?
  public let focusedCellId: String?

  public init(
    slots: [RadiusNativeTabSlot] = [],
    activeSlotId: String? = nil,
    focusedCellId: String? = nil
  ) {
    self.slots = slots
    self.activeSlotId = activeSlotId
    self.focusedCellId = focusedCellId
  }

  private enum CodingKeys: String, CodingKey {
    case slots
    case activeSlotId
    case focusedCellId
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    slots = try values.decodeIfPresent([RadiusNativeTabSlot].self, forKey: .slots) ?? []
    activeSlotId = try values.decodeIfPresent(String.self, forKey: .activeSlotId)
    focusedCellId = try values.decodeIfPresent(String.self, forKey: .focusedCellId)
  }
}

public struct RadiusNativeAddressBarPresentation: Codable, Equatable, Sendable {
  public let tabId: Int?
  public let url: String
  public let displayTitle: String?
  public let displaySubtitle: String?
  public let displayPathLabel: String?
  public let displayPathLabelTrailingSlash: Bool
  public let loading: Bool
  public let loadProgress: Double
  public let zoomPercent: Int?
  public let zoomSequence: Int?
  public let zoomCommand: RadiusNativePageZoomCommand?
  public let zoomOccurredAtMs: Double?

  public init(
    tabId: Int? = nil,
    url: String = "",
    displayTitle: String? = nil,
    displaySubtitle: String? = nil,
    displayPathLabel: String? = nil,
    displayPathLabelTrailingSlash: Bool = false,
    loading: Bool = false,
    loadProgress: Double = 1,
    zoomPercent: Int? = nil,
    zoomSequence: Int? = nil,
    zoomCommand: RadiusNativePageZoomCommand? = nil,
    zoomOccurredAtMs: Double? = nil
  ) {
    self.tabId = tabId
    self.url = url
    self.displayTitle = displayTitle
    self.displaySubtitle = displaySubtitle
    self.displayPathLabel = displayPathLabel
    self.displayPathLabelTrailingSlash = displayPathLabelTrailingSlash
    self.loading = loading
    self.loadProgress = loadProgress
    self.zoomPercent = zoomPercent
    self.zoomSequence = zoomSequence
    self.zoomCommand = zoomCommand
    self.zoomOccurredAtMs = zoomOccurredAtMs
  }

  private enum CodingKeys: String, CodingKey {
    case tabId
    case url
    case displayTitle
    case displaySubtitle
    case displayPathLabel
    case displayPathLabelTrailingSlash
    case loading
    case loadProgress
    case zoomPercent
    case zoomSequence
    case zoomCommand
    case zoomOccurredAtMs
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    tabId = try values.decodeIfPresent(Int.self, forKey: .tabId)
    url = try values.decodeIfPresent(String.self, forKey: .url) ?? ""
    displayTitle = try values.decodeIfPresent(String.self, forKey: .displayTitle)
    displaySubtitle = try values.decodeIfPresent(String.self, forKey: .displaySubtitle)
    displayPathLabel = try values.decodeIfPresent(String.self, forKey: .displayPathLabel)
    displayPathLabelTrailingSlash =
      try values.decodeIfPresent(Bool.self, forKey: .displayPathLabelTrailingSlash) ?? false
    loading = try values.decodeIfPresent(Bool.self, forKey: .loading) ?? false
    loadProgress = try values.decodeIfPresent(Double.self, forKey: .loadProgress) ?? 1
    let decodedZoomPercent = try values.decodeIfPresent(Int.self, forKey: .zoomPercent)
    let decodedZoomSequence = try values.decodeIfPresent(Int.self, forKey: .zoomSequence)
    let decodedZoomCommand = try values.decodeIfPresent(
      RadiusNativePageZoomCommand.self,
      forKey: .zoomCommand
    )
    let decodedZoomOccurredAtMs = try values.decodeIfPresent(
      Double.self,
      forKey: .zoomOccurredAtMs
    )
    let hasCompleteZoomEvent = decodedZoomPercent != nil && decodedZoomSequence != nil
      && decodedZoomCommand != nil && decodedZoomOccurredAtMs != nil
    zoomPercent = hasCompleteZoomEvent ? decodedZoomPercent : nil
    zoomSequence = hasCompleteZoomEvent ? decodedZoomSequence : nil
    zoomCommand = hasCompleteZoomEvent ? decodedZoomCommand : nil
    zoomOccurredAtMs = hasCompleteZoomEvent ? decodedZoomOccurredAtMs : nil
  }
}

public struct RadiusNativeDownloadsPresentation: Codable, Equatable, Sendable {
  public let visible: Bool
  public let showProgress: Bool
  public let progress: Double
  public let progressCompletionMs: Double
  public let shimmering: Bool

  public init(
    visible: Bool = false,
    showProgress: Bool = false,
    progress: Double = 0,
    progressCompletionMs: Double = 0,
    shimmering: Bool = false
  ) {
    self.visible = visible
    self.showProgress = showProgress
    self.progress = min(1, max(0, progress))
    self.progressCompletionMs = min(60_000, max(0, progressCompletionMs))
    self.shimmering = shimmering
  }

  private enum CodingKeys: String, CodingKey {
    case visible
    case showProgress
    case progress
    case progressCompletionMs
    case shimmering
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    self.init(
      visible: try values.decodeIfPresent(Bool.self, forKey: .visible) ?? false,
      showProgress: try values.decodeIfPresent(Bool.self, forKey: .showProgress) ?? false,
      progress: try values.decodeIfPresent(Double.self, forKey: .progress) ?? 0,
      progressCompletionMs:
        try values.decodeIfPresent(Double.self, forKey: .progressCompletionMs) ?? 0,
      shimmering: try values.decodeIfPresent(Bool.self, forKey: .shimmering) ?? false
    )
  }
}

public enum RadiusNativeBookmarkBarItemType: String, Codable, Sendable {
  case bookmark
  case folder
}

public struct RadiusNativeBookmarkBarItem: Codable, Equatable, Identifiable, Sendable {
  public let type: RadiusNativeBookmarkBarItemType
  public let id: String
  public let title: String
  public let url: String?
  public let faviconUrl: String?
  public let children: [RadiusNativeBookmarkBarItem]

  public init(
    type: RadiusNativeBookmarkBarItemType,
    id: String,
    title: String,
    url: String? = nil,
    faviconUrl: String? = nil,
    children: [RadiusNativeBookmarkBarItem] = []
  ) {
    self.type = type
    self.id = id
    self.title = title
    self.url = url
    self.faviconUrl = faviconUrl
    self.children = children
  }
}

public enum RadiusNativeBookmarkBarVisibility: String, Codable, Sendable {
  case always
  case newtab
  case never
}

public struct RadiusNativeBookmarkBarPresentation: Codable, Equatable, Sendable {
  public let revision: Int
  public let visibility: RadiusNativeBookmarkBarVisibility
  public let items: [RadiusNativeBookmarkBarItem]

  public init(
    revision: Int = 0,
    visibility: RadiusNativeBookmarkBarVisibility = .newtab,
    items: [RadiusNativeBookmarkBarItem] = []
  ) {
    self.revision = revision
    self.visibility = visibility
    self.items = items
  }
}

public struct RadiusNativeBrowserShellState: Codable, Equatable, Sendable {
  public let protocolVersion: Int
  public let revision: Int
  public let nativeRevision: Int
  public let nativeLayoutRevision: Int
  public let shellId: String
  public let profileName: String
  public let spaces: [RadiusNativeSpace]
  public let spaceSwipeHaptics: Bool
  public let sidebarOnRight: Bool
  public let stackSplitTabFavicons: Bool
  public let spaceLook: RadiusNativeSpaceLook?
  public let spaceCreation: RadiusNativeSpaceCreationOptions
  public let accentColor: String
  public let dark: Bool
  public let privateWindow: Bool
  public let pagePopup: Bool
  public let chatTextColor: String?
  public let sidebarCollapsed: Bool
  public let activeTabId: Int?
  public let sidebarWidth: Double
  public let sidebarMinimumWidth: Double
  public let contentFullscreen: Bool
  public let contentFullscreenWebContentsId: Int?
  public let browserContentHidden: Bool
  public let singlePaneLayout: RadiusNativeSinglePaneLayout
  public let splitPaneToolbars: [RadiusNativeSplitPaneToolbar]
  public var focusedSplitPaneToolbar: RadiusNativeSplitPaneToolbar? {
    splitPaneToolbars.first(where: {
      $0.cellId == splitLayout.focusedCellId && $0.tabId == activeTabId
    })
  }
  public let addressBarPresentation: RadiusNativeAddressBarPresentation
  public let nativeSplitControlEnabled: Bool
  public let projectsCollapsed: Bool
  public let downloadsPresentation: RadiusNativeDownloadsPresentation
  public let updatePresentation: RadiusNativeUpdatePresentation
  public let bookmarkBar: RadiusNativeBookmarkBarPresentation
  public let tabs: [RadiusNativeTab]
  public let tabGroups: [RadiusNativeTabGroup]
  public let tabSections: [RadiusNativeTabSection]
  public let splitLayout: RadiusNativeTabLayout

  private enum CodingKeys: String, CodingKey {
    case protocolVersion
    case revision
    case nativeRevision
    case nativeLayoutRevision
    case shellId
    case profileName
    case spaces
    case spaceSwipeHaptics
    case sidebarOnRight
    case stackSplitTabFavicons
    case spaceCreation
    case spaceLook
    case accentColor
    case dark
    case privateWindow
    case pagePopup
    case chatTextColor
    case sidebarCollapsed
    case activeTabId
    case sidebarWidth
    case sidebarMinimumWidth
    case contentFullscreen
    case contentFullscreenWebContentsId
    case browserContentHidden
    case singlePaneLayout
    case splitPaneToolbars
    case addressBarPresentation
    case nativeSplitControlEnabled
    case projectsCollapsed
    case downloadsPresentation
    case updatePresentation
    case bookmarkBar
    case tabs
    case tabGroups
    case tabSections
    case splitLayout
  }

  public init(
    protocolVersion: Int = RadiusNativeShellProtocol.version,
    revision: Int = 0,
    nativeRevision: Int = 0,
    nativeLayoutRevision: Int = 0,
    shellId: String,
    profileName: String = "Profile",
    spaces: [RadiusNativeSpace] = [],
    spaceSwipeHaptics: Bool = true,
    sidebarOnRight: Bool = false,
    stackSplitTabFavicons: Bool = false,
    spaceCreation: RadiusNativeSpaceCreationOptions = .init(),
    spaceLook: RadiusNativeSpaceLook? = nil,
    accentColor: String = "#7c5cff",
    dark: Bool = false,
    privateWindow: Bool = false,
    pagePopup: Bool = false,
    chatTextColor: String? = nil,
    sidebarCollapsed: Bool = false,
    activeTabId: Int? = nil,
    sidebarWidth: Double = RadiusNativeShellProtocol.sidebarWidth,
    sidebarMinimumWidth: Double = RadiusNativeShellProtocol.sidebarMinimumWidth,
    contentFullscreen: Bool = false,
    contentFullscreenWebContentsId: Int? = nil,
    browserContentHidden: Bool = false,
    singlePaneLayout: RadiusNativeSinglePaneLayout = .init(),
    splitPaneToolbars: [RadiusNativeSplitPaneToolbar] = [],
    focusedSplitPaneToolbar: RadiusNativeSplitPaneToolbar? = nil,
    addressBarPresentation: RadiusNativeAddressBarPresentation = .init(),
    nativeSplitControlEnabled: Bool = false,
    projectsCollapsed: Bool = false,
    downloadsPresentation: RadiusNativeDownloadsPresentation = .init(),
    updatePresentation: RadiusNativeUpdatePresentation = .init(),
    bookmarkBar: RadiusNativeBookmarkBarPresentation = .init(),
    tabs: [RadiusNativeTab] = [],
    tabGroups: [RadiusNativeTabGroup] = [],
    tabSections: [RadiusNativeTabSection] = [],
    splitLayout: RadiusNativeTabLayout = .init()
  ) {
    self.protocolVersion = protocolVersion
    self.revision = revision
    self.nativeRevision = nativeRevision
    self.nativeLayoutRevision = nativeLayoutRevision
    self.shellId = shellId
    self.profileName = profileName
    self.spaces = spaces
    self.spaceSwipeHaptics = spaceSwipeHaptics
    self.sidebarOnRight = sidebarOnRight
    self.stackSplitTabFavicons = stackSplitTabFavicons
    self.spaceCreation = spaceCreation
    self.spaceLook = spaceLook?.valid == true ? spaceLook : nil
    self.accentColor = accentColor
    self.dark = dark
    self.privateWindow = privateWindow
    self.pagePopup = pagePopup
    self.chatTextColor = chatTextColor
    self.sidebarCollapsed = sidebarCollapsed
    self.activeTabId = activeTabId
    self.sidebarWidth = sidebarWidth
    self.sidebarMinimumWidth = sidebarMinimumWidth
    self.contentFullscreenWebContentsId = contentFullscreenWebContentsId
    self.contentFullscreen = contentFullscreenWebContentsId != nil || contentFullscreen
    self.browserContentHidden = browserContentHidden
    self.singlePaneLayout = singlePaneLayout
    self.splitPaneToolbars = splitPaneToolbars.isEmpty
      ? [focusedSplitPaneToolbar].compactMap { $0 }
      : splitPaneToolbars
    self.addressBarPresentation = addressBarPresentation
    self.nativeSplitControlEnabled = nativeSplitControlEnabled
    self.projectsCollapsed = projectsCollapsed
    self.downloadsPresentation = downloadsPresentation
    self.updatePresentation = updatePresentation
    self.bookmarkBar = bookmarkBar
    self.tabs = tabs
    self.tabGroups = tabGroups
    self.tabSections = tabSections
    self.splitLayout = splitLayout
  }

  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    protocolVersion =
      try values.decodeIfPresent(Int.self, forKey: .protocolVersion)
      ?? RadiusNativeShellProtocol.version
    guard protocolVersion == RadiusNativeShellProtocol.version else {
      throw DecodingError.dataCorruptedError(
        forKey: .protocolVersion,
        in: values,
        debugDescription:
          "Unsupported native shell protocol version \(protocolVersion); expected \(RadiusNativeShellProtocol.version)"
      )
    }
    revision = try values.decodeIfPresent(Int.self, forKey: .revision) ?? 0
    nativeRevision = try values.decodeIfPresent(Int.self, forKey: .nativeRevision) ?? 0
    nativeLayoutRevision =
      try values.decodeIfPresent(Int.self, forKey: .nativeLayoutRevision) ?? 0
    shellId = try values.decodeIfPresent(String.self, forKey: .shellId) ?? ""
    profileName = try values.decodeIfPresent(String.self, forKey: .profileName) ?? "Profile"
    spaces = RadiusNativeSpace.normalized(try values.decodeIfPresent([RadiusNativeSpace].self, forKey: .spaces) ?? [])
    spaceSwipeHaptics = try values.decodeIfPresent(Bool.self, forKey: .spaceSwipeHaptics) ?? true
    sidebarOnRight = try values.decodeIfPresent(Bool.self, forKey: .sidebarOnRight) ?? false
    stackSplitTabFavicons = try values.decodeIfPresent(Bool.self, forKey: .stackSplitTabFavicons) ?? false
    spaceCreation = try values.decodeIfPresent(RadiusNativeSpaceCreationOptions.self, forKey: .spaceCreation) ?? .init()
    let decodedLook = try? values.decodeIfPresent(RadiusNativeSpaceLook.self, forKey: .spaceLook)
    spaceLook = decodedLook?.valid == true ? decodedLook : nil
    accentColor = try values.decodeIfPresent(String.self, forKey: .accentColor) ?? "#7c5cff"
    dark = try values.decodeIfPresent(Bool.self, forKey: .dark) ?? false
    privateWindow = try values.decodeIfPresent(Bool.self, forKey: .privateWindow) ?? false
    pagePopup = try values.decodeIfPresent(Bool.self, forKey: .pagePopup) ?? false
    chatTextColor = try values.decodeIfPresent(String.self, forKey: .chatTextColor)
    sidebarCollapsed = try values.decodeIfPresent(Bool.self, forKey: .sidebarCollapsed) ?? false
    activeTabId = try values.decodeIfPresent(Int.self, forKey: .activeTabId)
    sidebarWidth =
      try values.decodeIfPresent(Double.self, forKey: .sidebarWidth)
      ?? RadiusNativeShellProtocol.sidebarWidth
    sidebarMinimumWidth =
      try values.decodeIfPresent(Double.self, forKey: .sidebarMinimumWidth)
      ?? RadiusNativeShellProtocol.sidebarMinimumWidth
    let decodedContentFullscreen = try values.decodeIfPresent(
      Bool.self,
      forKey: .contentFullscreen
    ) ?? false
    contentFullscreenWebContentsId = try values.decodeIfPresent(
      Int.self,
      forKey: .contentFullscreenWebContentsId
    )
    contentFullscreen = contentFullscreenWebContentsId != nil || decodedContentFullscreen
    browserContentHidden = try values.decodeIfPresent(
      Bool.self,
      forKey: .browserContentHidden
    ) ?? false
    singlePaneLayout =
      try values.decodeIfPresent(
        RadiusNativeSinglePaneLayout.self,
        forKey: .singlePaneLayout
      ) ?? .init()
    splitPaneToolbars = try values.decodeIfPresent(
      [RadiusNativeSplitPaneToolbar].self,
      forKey: .splitPaneToolbars
    ) ?? []
    addressBarPresentation =
      try values.decodeIfPresent(
        RadiusNativeAddressBarPresentation.self,
        forKey: .addressBarPresentation
      ) ?? .init()
    nativeSplitControlEnabled =
      try values.decodeIfPresent(
        Bool.self,
        forKey: .nativeSplitControlEnabled
      ) ?? false
    projectsCollapsed = try values.decodeIfPresent(Bool.self, forKey: .projectsCollapsed) ?? false
    downloadsPresentation = try values.decodeIfPresent(
      RadiusNativeDownloadsPresentation.self,
      forKey: .downloadsPresentation
    ) ?? .init()
    updatePresentation = try values.decodeIfPresent(
      RadiusNativeUpdatePresentation.self, forKey: .updatePresentation
    ) ?? .init()
    bookmarkBar = try values.decodeIfPresent(
      RadiusNativeBookmarkBarPresentation.self,
      forKey: .bookmarkBar
    ) ?? .init()
    tabs = try values.decodeIfPresent([RadiusNativeTab].self, forKey: .tabs) ?? []
    tabGroups = try values.decodeIfPresent([RadiusNativeTabGroup].self, forKey: .tabGroups) ?? []
    tabSections =
      try values.decodeIfPresent([RadiusNativeTabSection].self, forKey: .tabSections) ?? []
    splitLayout =
      try values.decodeIfPresent(RadiusNativeTabLayout.self, forKey: .splitLayout) ?? .init()
  }

  public func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    try values.encode(protocolVersion, forKey: .protocolVersion)
    try values.encode(revision, forKey: .revision)
    try values.encode(nativeRevision, forKey: .nativeRevision)
    try values.encode(nativeLayoutRevision, forKey: .nativeLayoutRevision)
    try values.encode(shellId, forKey: .shellId)
    try values.encode(profileName, forKey: .profileName)
    try values.encode(spaces, forKey: .spaces)
    try values.encode(spaceSwipeHaptics, forKey: .spaceSwipeHaptics)
    try values.encode(sidebarOnRight, forKey: .sidebarOnRight)
    try values.encode(stackSplitTabFavicons, forKey: .stackSplitTabFavicons)
    try values.encode(spaceCreation, forKey: .spaceCreation)
    try values.encodeIfPresent(spaceLook, forKey: .spaceLook)
    try values.encode(accentColor, forKey: .accentColor)
    try values.encode(dark, forKey: .dark)
    try values.encode(privateWindow, forKey: .privateWindow)
    try values.encode(pagePopup, forKey: .pagePopup)
    try values.encodeIfPresent(chatTextColor, forKey: .chatTextColor)
    try values.encode(sidebarCollapsed, forKey: .sidebarCollapsed)
    if let activeTabId {
      try values.encode(activeTabId, forKey: .activeTabId)
    } else {
      try values.encodeNil(forKey: .activeTabId)
    }
    try values.encode(sidebarWidth, forKey: .sidebarWidth)
    try values.encode(sidebarMinimumWidth, forKey: .sidebarMinimumWidth)
    try values.encode(contentFullscreen, forKey: .contentFullscreen)
    if let contentFullscreenWebContentsId {
      try values.encode(
        contentFullscreenWebContentsId,
        forKey: .contentFullscreenWebContentsId
      )
    } else {
      try values.encodeNil(forKey: .contentFullscreenWebContentsId)
    }
    try values.encode(browserContentHidden, forKey: .browserContentHidden)
    try values.encode(singlePaneLayout, forKey: .singlePaneLayout)
    try values.encode(splitPaneToolbars, forKey: .splitPaneToolbars)
    try values.encode(addressBarPresentation, forKey: .addressBarPresentation)
    try values.encode(nativeSplitControlEnabled, forKey: .nativeSplitControlEnabled)
    try values.encode(projectsCollapsed, forKey: .projectsCollapsed)
    try values.encode(downloadsPresentation, forKey: .downloadsPresentation)
    try values.encode(updatePresentation, forKey: .updatePresentation)
    try values.encode(bookmarkBar, forKey: .bookmarkBar)
    try values.encode(tabs, forKey: .tabs)
    try values.encode(tabGroups, forKey: .tabGroups)
    try values.encode(tabSections, forKey: .tabSections)
    try values.encode(splitLayout, forKey: .splitLayout)
  }
}

extension NSColor {
  static func radiusHex(_ value: String, fallback: NSColor) -> NSColor {
    var hex = value.trimmingCharacters(in: .whitespacesAndNewlines)
    if hex.hasPrefix("#") { hex.removeFirst() }
    guard hex.count == 6, let rgb = UInt64(hex, radix: 16) else { return fallback }
    return NSColor(
      srgbRed: CGFloat((rgb >> 16) & 0xff) / 255,
      green: CGFloat((rgb >> 8) & 0xff) / 255,
      blue: CGFloat(rgb & 0xff) / 255,
      alpha: 1
    )
  }
}
