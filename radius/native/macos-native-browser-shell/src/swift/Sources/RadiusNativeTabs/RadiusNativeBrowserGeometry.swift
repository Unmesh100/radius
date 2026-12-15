import CoreGraphics
import Foundation

public struct RadiusNativeExtensionAction: Codable, Equatable, Sendable {
  public let extensionId: String
  public let extensionName: String
  public let title: String
  public let enabled: Bool
  public let toolbarOrder: Int
  public let badgeText: String
  public let badgeBackgroundColor: [Int]
  public let badgeTextColor: [Int]
  public let hasPopup: Bool
  public let popupOpen: Bool
  public let iconUrl: String

  public init(
    extensionId: String,
    extensionName: String = "",
    title: String = "",
    enabled: Bool = true,
    toolbarOrder: Int = 0,
    badgeText: String = "",
    badgeBackgroundColor: [Int] = [0, 0, 0, 0],
    badgeTextColor: [Int] = [255, 255, 255, 255],
    hasPopup: Bool = false,
    popupOpen: Bool = false,
    iconUrl: String = ""
  ) {
    self.extensionId = extensionId
    self.extensionName = extensionName
    self.title = title
    self.enabled = enabled
    self.toolbarOrder = toolbarOrder
    self.badgeText = badgeText
    self.badgeBackgroundColor = badgeBackgroundColor
    self.badgeTextColor = badgeTextColor
    self.hasPopup = hasPopup
    self.popupOpen = popupOpen
    self.iconUrl = iconUrl
  }

  public var accessibilityLabel: String {
    let name = extensionName.trimmingCharacters(in: .whitespacesAndNewlines)
    if !name.isEmpty { return name }
    let actionTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return actionTitle.isEmpty ? "Extension" : actionTitle
  }
}

public struct RadiusNativeSinglePaneLayout: Codable, Equatable, Sendable {
  public let layoutRevision: Int
  public let enabled: Bool
  public let targetWebContentsId: Int?
  public let bookmarksVisible: Bool
  public let extensionToolbarVisible: Bool
  public let extensionActions: [RadiusNativeExtensionAction]
  public let terminalActionVisible: Bool
  public let terminalActionEnabled: Bool
  public let diffActionVisible: Bool
  public let diffActionEnabled: Bool
  public let pwaInstallActionVisible: Bool
  public let pwaInstallActionEnabled: Bool
  public let pwaInstallAppName: String?
  public let bookmarkActionVisible: Bool
  public let bookmarkActionEnabled: Bool
  public let bookmarkActionBookmarked: Bool
  public let permissionPromptHost: String?
  public let permissionPromptId: String?
  public let permissionPromptKind: String?
  public let siteMenuVisible: Bool
  public let siteActionEnabled: Bool
  public let siteActionMenuOpen: Bool
  public let siteActionPrivateBrowsing: Bool

  private enum CodingKeys: String, CodingKey {
    case layoutRevision
    case enabled
    case targetWebContentsId
    case bookmarksVisible
    case extensionToolbarVisible
    case extensionActions
    case terminalActionVisible
    case terminalActionEnabled
    case diffActionVisible
    case diffActionEnabled
    case pwaInstallActionVisible
    case pwaInstallActionEnabled
    case pwaInstallAppName
    case bookmarkActionVisible
    case bookmarkActionEnabled
    case bookmarkActionBookmarked
    case permissionPromptHost
    case permissionPromptId
    case permissionPromptKind
    case siteMenuVisible
    case siteActionEnabled
    case siteActionMenuOpen
    case siteActionPrivateBrowsing
  }

  public init(
    layoutRevision: Int = 0,
    enabled: Bool = false,
    targetWebContentsId: Int? = nil,
    bookmarksVisible: Bool = false,
    extensionToolbarVisible: Bool = false,
    extensionActions: [RadiusNativeExtensionAction] = [],
    terminalActionVisible: Bool = false,
    terminalActionEnabled: Bool = false,
    diffActionVisible: Bool = false,
    diffActionEnabled: Bool = false,
    pwaInstallActionVisible: Bool = false,
    pwaInstallActionEnabled: Bool = false,
    pwaInstallAppName: String? = nil,
    bookmarkActionVisible: Bool = false,
    bookmarkActionEnabled: Bool = false,
    bookmarkActionBookmarked: Bool = false,
    permissionPromptHost: String? = nil,
    permissionPromptId: String? = nil,
    permissionPromptKind: String? = nil,
    siteMenuVisible: Bool = false,
    siteActionEnabled: Bool = false,
    siteActionMenuOpen: Bool = false,
    siteActionPrivateBrowsing: Bool = false
  ) {
    self.layoutRevision = layoutRevision
    self.enabled = enabled
    self.targetWebContentsId = targetWebContentsId
    self.bookmarksVisible = bookmarksVisible
    self.extensionToolbarVisible = extensionToolbarVisible
    self.extensionActions = extensionActions
    self.terminalActionVisible = terminalActionVisible
    self.terminalActionEnabled = terminalActionEnabled
    self.diffActionVisible = diffActionVisible
    self.diffActionEnabled = diffActionEnabled
    self.pwaInstallActionVisible = pwaInstallActionVisible
    self.pwaInstallActionEnabled = pwaInstallActionEnabled
    self.pwaInstallAppName = pwaInstallAppName
    self.bookmarkActionVisible = bookmarkActionVisible
    self.bookmarkActionEnabled = bookmarkActionEnabled
    self.bookmarkActionBookmarked = bookmarkActionBookmarked
    self.permissionPromptHost = permissionPromptHost
    self.permissionPromptId = permissionPromptId
    self.permissionPromptKind = permissionPromptKind
    self.siteMenuVisible = siteMenuVisible
    self.siteActionEnabled = siteActionEnabled
    self.siteActionMenuOpen = siteActionMenuOpen
    self.siteActionPrivateBrowsing = siteActionPrivateBrowsing
  }

  public func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    try values.encode(layoutRevision, forKey: .layoutRevision)
    try values.encode(enabled, forKey: .enabled)
    if let targetWebContentsId {
      try values.encode(targetWebContentsId, forKey: .targetWebContentsId)
    } else {
      try values.encodeNil(forKey: .targetWebContentsId)
    }
    try values.encode(bookmarksVisible, forKey: .bookmarksVisible)
    try values.encode(extensionToolbarVisible, forKey: .extensionToolbarVisible)
    try values.encode(extensionActions, forKey: .extensionActions)
    try values.encode(terminalActionVisible, forKey: .terminalActionVisible)
    try values.encode(terminalActionEnabled, forKey: .terminalActionEnabled)
    try values.encode(diffActionVisible, forKey: .diffActionVisible)
    try values.encode(diffActionEnabled, forKey: .diffActionEnabled)
    try values.encode(pwaInstallActionVisible, forKey: .pwaInstallActionVisible)
    try values.encode(pwaInstallActionEnabled, forKey: .pwaInstallActionEnabled)
    try values.encode(pwaInstallAppName, forKey: .pwaInstallAppName)
    try values.encode(bookmarkActionVisible, forKey: .bookmarkActionVisible)
    try values.encode(bookmarkActionEnabled, forKey: .bookmarkActionEnabled)
    try values.encode(bookmarkActionBookmarked, forKey: .bookmarkActionBookmarked)
    try values.encode(permissionPromptHost, forKey: .permissionPromptHost)
    try values.encode(permissionPromptId, forKey: .permissionPromptId)
    try values.encode(permissionPromptKind, forKey: .permissionPromptKind)
    try values.encode(siteMenuVisible, forKey: .siteMenuVisible)
    try values.encode(siteActionEnabled, forKey: .siteActionEnabled)
    try values.encode(siteActionMenuOpen, forKey: .siteActionMenuOpen)
    try values.encode(siteActionPrivateBrowsing, forKey: .siteActionPrivateBrowsing)
  }
}

public struct RadiusNativeSplitPaneToolbar: Codable, Equatable, Sendable {
  public let presentationRevision: Int
  public let cellId: String
  public let tabId: Int
  public let bookmarksVisible: Bool
  public let viewportHostingEligible: Bool
  public let addressBarPresentation: RadiusNativeAddressBarPresentation
  public let extensionToolbarVisible: Bool
  public let extensionActions: [RadiusNativeExtensionAction]
  public let terminalActionVisible: Bool
  public let terminalActionEnabled: Bool
  public let diffActionVisible: Bool
  public let diffActionEnabled: Bool
  public let pwaInstallActionVisible: Bool
  public let pwaInstallActionEnabled: Bool
  public let pwaInstallAppName: String?
  public let bookmarkActionVisible: Bool
  public let bookmarkActionEnabled: Bool
  public let bookmarkActionBookmarked: Bool
  public let permissionPromptHost: String?
  public let permissionPromptId: String?
  public let permissionPromptKind: String?
  public let siteMenuVisible: Bool
  public let siteActionEnabled: Bool
  public let siteActionMenuOpen: Bool
  public let siteActionPrivateBrowsing: Bool
  public let splitActionVisible: Bool
  public let splitActionEnabled: Bool
  public let closeSplitVisible: Bool
  public let closeSplitEnabled: Bool
  public let trailingExtensionActionCount: Int
  public let trailingTerminalActionVisible: Bool
  public let trailingDiffActionVisible: Bool
  public let trailingCloseSplitVisible: Bool

  public init(
    presentationRevision: Int = 0,
    cellId: String,
    tabId: Int,
    bookmarksVisible: Bool = false,
    viewportHostingEligible: Bool = true,
    addressBarPresentation: RadiusNativeAddressBarPresentation,
    extensionToolbarVisible: Bool = false,
    extensionActions: [RadiusNativeExtensionAction] = [],
    terminalActionVisible: Bool = false,
    terminalActionEnabled: Bool = false,
    diffActionVisible: Bool = false,
    diffActionEnabled: Bool = false,
    pwaInstallActionVisible: Bool = false,
    pwaInstallActionEnabled: Bool = false,
    pwaInstallAppName: String? = nil,
    bookmarkActionVisible: Bool = false,
    bookmarkActionEnabled: Bool = false,
    bookmarkActionBookmarked: Bool = false,
    permissionPromptHost: String? = nil,
    permissionPromptId: String? = nil,
    permissionPromptKind: String? = nil,
    siteMenuVisible: Bool = false,
    siteActionEnabled: Bool = false,
    siteActionMenuOpen: Bool = false,
    siteActionPrivateBrowsing: Bool = false,
    splitActionVisible: Bool = false,
    splitActionEnabled: Bool = false,
    closeSplitVisible: Bool = true,
    closeSplitEnabled: Bool = true,
    trailingExtensionActionCount: Int = 0,
    trailingTerminalActionVisible: Bool = false,
    trailingDiffActionVisible: Bool = false,
    trailingCloseSplitVisible: Bool = true
  ) {
    self.presentationRevision = presentationRevision
    self.cellId = cellId
    self.tabId = tabId
    self.bookmarksVisible = bookmarksVisible
    self.viewportHostingEligible = viewportHostingEligible
    self.addressBarPresentation = addressBarPresentation
    self.extensionToolbarVisible = extensionToolbarVisible
    self.extensionActions = extensionActions
    self.terminalActionVisible = terminalActionVisible
    self.terminalActionEnabled = terminalActionEnabled
    self.diffActionVisible = diffActionVisible
    self.diffActionEnabled = diffActionEnabled
    self.pwaInstallActionVisible = pwaInstallActionVisible
    self.pwaInstallActionEnabled = pwaInstallActionEnabled
    self.pwaInstallAppName = pwaInstallAppName
    self.bookmarkActionVisible = bookmarkActionVisible
    self.bookmarkActionEnabled = bookmarkActionEnabled
    self.bookmarkActionBookmarked = bookmarkActionBookmarked
    self.permissionPromptHost = permissionPromptHost
    self.permissionPromptId = permissionPromptId
    self.permissionPromptKind = permissionPromptKind
    self.siteMenuVisible = siteMenuVisible
    self.siteActionEnabled = siteActionEnabled
    self.siteActionMenuOpen = siteActionMenuOpen
    self.siteActionPrivateBrowsing = siteActionPrivateBrowsing
    self.splitActionVisible = splitActionVisible
    self.splitActionEnabled = splitActionEnabled
    self.closeSplitVisible = closeSplitVisible
    self.closeSplitEnabled = closeSplitEnabled
    self.trailingExtensionActionCount = trailingExtensionActionCount
    self.trailingTerminalActionVisible = trailingTerminalActionVisible
    self.trailingDiffActionVisible = trailingDiffActionVisible
    self.trailingCloseSplitVisible = trailingCloseSplitVisible
  }
}

public typealias RadiusNativeFocusedSplitPaneToolbar = RadiusNativeSplitPaneToolbar

public struct RadiusNativeBrowserGeometryRect: Codable, Equatable, Sendable {
  public let x: Double
  public let y: Double
  public let width: Double
  public let height: Double

  public init(x: Double, y: Double, width: Double, height: Double) {
    self.x = x
    self.y = y
    self.width = width
    self.height = height
  }

  init(_ rect: CGRect) {
    self.init(
      x: Double(rect.origin.x),
      y: Double(rect.origin.y),
      width: Double(rect.width),
      height: Double(rect.height)
    )
  }

  var cgRect: CGRect {
    CGRect(x: x, y: y, width: width, height: height)
  }
}

public struct RadiusNativeBrowserGeometryLayout: Equatable, Sendable {
  public let enabled: Bool
  public let targetWebContentsId: Int?
  public let windowContentBounds: CGRect
  public let mainRendererFrame: CGRect
  public let sidebarFrame: CGRect?
  public let browserCardFrame: CGRect?
  public let toolbarFrame: CGRect?
  public let addressBarFrame: CGRect?
  public let omniboxSurfaceFrame: CGRect?
  public let omniboxActivationFrame: CGRect?
  public let splitControlFrame: CGRect?
  public let pwaControlFrame: CGRect?
  public let bookmarkControlFrame: CGRect?
  public let siteControlFrame: CGRect?
  public let extensionToolbarFrame: CGRect?
  public let terminalControlFrame: CGRect?
  public let diffControlFrame: CGRect?
  public let bookmarksFrame: CGRect?
  public let viewportRect: CGRect?
}

public struct RadiusNativeBrowserGeometry: Codable, Equatable, Sendable {
  public let protocolVersion: Int
  public let shellId: String
  public let layoutRevision: Int
  public let nativeLayoutRevision: Int
  public let sequence: Int
  public let enabled: Bool
  public let targetWebContentsId: Int?
  public let windowContentBounds: RadiusNativeBrowserGeometryRect
  public let mainRendererFrame: RadiusNativeBrowserGeometryRect
  public let sidebarFrame: RadiusNativeBrowserGeometryRect?
  public let browserCardFrame: RadiusNativeBrowserGeometryRect?
  public let toolbarFrame: RadiusNativeBrowserGeometryRect?
  public let addressBarFrame: RadiusNativeBrowserGeometryRect?
  public let omniboxActivationFrame: RadiusNativeBrowserGeometryRect?
  public let splitControlFrame: RadiusNativeBrowserGeometryRect?
  public let tearOutTargetLayout: RadiusNativeTearOutTargetLayout?
  public let bookmarksFrame: RadiusNativeBrowserGeometryRect?
  public let viewportRect: RadiusNativeBrowserGeometryRect?
  public let splitViewports: [RadiusNativeBrowserSplitViewportGeometry]
  public let viewportVisibilityAuthoritative: Bool
  public let spaceCreationActive: Bool
  public let managedViewportTargetWebContentsIds: [Int]
  public let visibleViewportTargetWebContentsIds: [Int]

  private enum CodingKeys: String, CodingKey {
    case protocolVersion
    case shellId
    case layoutRevision
    case nativeLayoutRevision
    case sequence
    case enabled
    case targetWebContentsId
    case windowContentBounds
    case mainRendererFrame
    case sidebarFrame
    case browserCardFrame
    case toolbarFrame
    case addressBarFrame
    case omniboxActivationFrame
    case splitControlFrame
    case tearOutTargetLayout
    case bookmarksFrame
    case viewportRect
    case splitViewports
    case viewportVisibilityAuthoritative
    case spaceCreationActive
    case managedViewportTargetWebContentsIds
    case visibleViewportTargetWebContentsIds
  }

  init(
    shellId: String,
    layoutRevision: Int,
    nativeLayoutRevision: Int,
    sequence: Int,
    layout: RadiusNativeBrowserGeometryLayout,
    tearOutTargetLayout: RadiusNativeTearOutTargetLayout? = nil,
    splitViewports: [RadiusNativeBrowserSplitViewportGeometry] = [],
    viewportVisibilityAuthoritative: Bool = false,
    spaceCreationActive: Bool = false,
    managedViewportTargetWebContentsIds: [Int] = [],
    visibleViewportTargetWebContentsIds: [Int] = []
  ) {
    protocolVersion = RadiusNativeShellProtocol.version
    self.shellId = shellId
    self.layoutRevision = layoutRevision
    self.nativeLayoutRevision = nativeLayoutRevision
    self.sequence = sequence
    enabled = layout.enabled
    targetWebContentsId = layout.targetWebContentsId
    windowContentBounds = .init(layout.windowContentBounds)
    mainRendererFrame = .init(layout.mainRendererFrame)
    sidebarFrame = layout.sidebarFrame.map(RadiusNativeBrowserGeometryRect.init)
    browserCardFrame = layout.browserCardFrame.map(RadiusNativeBrowserGeometryRect.init)
    toolbarFrame = layout.toolbarFrame.map(RadiusNativeBrowserGeometryRect.init)
    addressBarFrame = layout.addressBarFrame.map(RadiusNativeBrowserGeometryRect.init)
    omniboxActivationFrame = layout.omniboxActivationFrame.map(
      RadiusNativeBrowserGeometryRect.init
    )
    splitControlFrame = layout.splitControlFrame.map(RadiusNativeBrowserGeometryRect.init)
    self.tearOutTargetLayout = tearOutTargetLayout
    bookmarksFrame = layout.bookmarksFrame.map(RadiusNativeBrowserGeometryRect.init)
    viewportRect = layout.viewportRect.map(RadiusNativeBrowserGeometryRect.init)
    self.splitViewports = splitViewports
    self.viewportVisibilityAuthoritative = viewportVisibilityAuthoritative
    self.spaceCreationActive = spaceCreationActive
    self.managedViewportTargetWebContentsIds = managedViewportTargetWebContentsIds
    self.visibleViewportTargetWebContentsIds = visibleViewportTargetWebContentsIds
  }

  public func encode(to encoder: Encoder) throws {
    var values = encoder.container(keyedBy: CodingKeys.self)
    try values.encode(protocolVersion, forKey: .protocolVersion)
    try values.encode(shellId, forKey: .shellId)
    try values.encode(layoutRevision, forKey: .layoutRevision)
    try values.encode(nativeLayoutRevision, forKey: .nativeLayoutRevision)
    try values.encode(sequence, forKey: .sequence)
    try values.encode(enabled, forKey: .enabled)
    if let targetWebContentsId {
      try values.encode(targetWebContentsId, forKey: .targetWebContentsId)
    } else {
      try values.encodeNil(forKey: .targetWebContentsId)
    }
    try values.encode(windowContentBounds, forKey: .windowContentBounds)
    try values.encode(mainRendererFrame, forKey: .mainRendererFrame)
    try encodeNullable(sidebarFrame, forKey: .sidebarFrame, into: &values)
    try encodeNullable(browserCardFrame, forKey: .browserCardFrame, into: &values)
    try encodeNullable(toolbarFrame, forKey: .toolbarFrame, into: &values)
    try encodeNullable(addressBarFrame, forKey: .addressBarFrame, into: &values)
    try encodeNullable(
      omniboxActivationFrame,
      forKey: .omniboxActivationFrame,
      into: &values
    )
    try encodeNullable(splitControlFrame, forKey: .splitControlFrame, into: &values)
    if let tearOutTargetLayout {
      try values.encode(tearOutTargetLayout, forKey: .tearOutTargetLayout)
    } else {
      try values.encodeNil(forKey: .tearOutTargetLayout)
    }
    try encodeNullable(bookmarksFrame, forKey: .bookmarksFrame, into: &values)
    try encodeNullable(viewportRect, forKey: .viewportRect, into: &values)
    try values.encode(splitViewports, forKey: .splitViewports)
    try values.encode(spaceCreationActive, forKey: .spaceCreationActive)
    try values.encode(
      viewportVisibilityAuthoritative,
      forKey: .viewportVisibilityAuthoritative
    )
    try values.encode(
      managedViewportTargetWebContentsIds,
      forKey: .managedViewportTargetWebContentsIds
    )
    try values.encode(
      visibleViewportTargetWebContentsIds,
      forKey: .visibleViewportTargetWebContentsIds
    )
  }

  private func encodeNullable(
    _ value: RadiusNativeBrowserGeometryRect?,
    forKey key: CodingKeys,
    into values: inout KeyedEncodingContainer<CodingKeys>
  ) throws {
    if let value {
      try values.encode(value, forKey: key)
    } else {
      try values.encodeNil(forKey: key)
    }
  }
}

public enum RadiusNativeBrowserGeometryEngine {
  public static let outerInset: CGFloat = 6
  public static let toolbarVerticalInset: CGFloat = 3
  public static let addressBarHeight: CGFloat = 31
  public static let toolbarBorderHeight: CGFloat = 1
  public static let bookmarksHeight: CGFloat = 36

  public static func layout(
    windowContentBounds: CGRect,
    sidebarWidth: CGFloat,
    sidebarMinimumWidth: CGFloat,
    sidebarMaximumWidth: CGFloat,
    sidebarCollapsed: Bool,
    sidebarOnRight: Bool = false,
    contentFullscreen: Bool,
    contentFullscreenWebContentsId: Int? = nil,
    nativeSplitControlEnabled: Bool = false,
    sidebarNavigation: Bool = false,
    pagePopup: Bool = false,
    input: RadiusNativeSinglePaneLayout
  ) -> RadiusNativeBrowserGeometryLayout {
    let bounds = CGRect(
      x: 0,
      y: 0,
      width: max(0, windowContentBounds.width),
      height: max(0, windowContentBounds.height)
    )
    let clampedSidebarWidth = min(
      max(sidebarMinimumWidth, sidebarWidth),
      sidebarMaximumWidth
    )
    let occupiedSidebarWidth = contentFullscreen || sidebarCollapsed || pagePopup ? 0 : clampedSidebarWidth
    let sidebarFrame = occupiedSidebarWidth > 0
      ? CGRect(x: sidebarOnRight ? bounds.width - occupiedSidebarWidth : 0, y: 0, width: occupiedSidebarWidth, height: bounds.height)
      : nil
    let browserContentBounds = CGRect(x: sidebarOnRight ? 0 : occupiedSidebarWidth, y: 0,
      width: max(0, bounds.width - occupiedSidebarWidth), height: bounds.height)
    let browserCardFrame = contentFullscreen || pagePopup
      ? bounds
      : CGRect(
        x: browserContentBounds.minX + outerInset,
        y: outerInset,
        width: max(0, browserContentBounds.width - outerInset * 2),
        height: max(0, bounds.height - (outerInset * 2))
      )
    if let contentFullscreenWebContentsId {
      return RadiusNativeBrowserGeometryLayout(
        enabled: true,
        targetWebContentsId: contentFullscreenWebContentsId,
        windowContentBounds: bounds,
        mainRendererFrame: bounds,
        sidebarFrame: nil,
        browserCardFrame: bounds,
        toolbarFrame: nil,
        addressBarFrame: nil,
        omniboxSurfaceFrame: nil,
        omniboxActivationFrame: nil,
        splitControlFrame: nil,
        pwaControlFrame: nil,
        bookmarkControlFrame: nil,
        siteControlFrame: nil,
        extensionToolbarFrame: nil,
        terminalControlFrame: nil,
        diffControlFrame: nil,
        bookmarksFrame: nil,
        viewportRect: bounds
      )
    }

    guard input.enabled, let targetWebContentsId = input.targetWebContentsId else {
      return RadiusNativeBrowserGeometryLayout(
        enabled: false,
        targetWebContentsId: nil,
        windowContentBounds: bounds,
        mainRendererFrame: browserContentBounds,
        sidebarFrame: sidebarFrame,
        browserCardFrame: browserCardFrame,
        toolbarFrame: nil,
        addressBarFrame: nil,
        omniboxSurfaceFrame: nil,
        omniboxActivationFrame: nil,
        splitControlFrame: nil,
        pwaControlFrame: nil,
        bookmarkControlFrame: nil,
        siteControlFrame: nil,
        extensionToolbarFrame: nil,
        terminalControlFrame: nil,
        diffControlFrame: nil,
        bookmarksFrame: nil,
        viewportRect: nil
      )
    }

    if contentFullscreen {
      return RadiusNativeBrowserGeometryLayout(
        enabled: true,
        targetWebContentsId: targetWebContentsId,
        windowContentBounds: bounds,
        mainRendererFrame: bounds,
        sidebarFrame: nil,
        browserCardFrame: bounds,
        toolbarFrame: nil,
        addressBarFrame: nil,
        omniboxSurfaceFrame: nil,
        omniboxActivationFrame: nil,
        splitControlFrame: nil,
        pwaControlFrame: nil,
        bookmarkControlFrame: nil,
        siteControlFrame: nil,
        extensionToolbarFrame: nil,
        terminalControlFrame: nil,
        diffControlFrame: nil,
        bookmarksFrame: nil,
        viewportRect: bounds
      )
    }

    if sidebarNavigation && !pagePopup {
      let origin = CGPoint(x: sidebarOnRight ? bounds.width - clampedSidebarWidth - outerInset : 0, y: 0)
      let chrome = RadiusNativeSidebarBrowserGeometry.toolbar(sidebarWidth: clampedSidebarWidth, sidebarOnRight: sidebarOnRight, floating: sidebarCollapsed, origin: origin)
      return RadiusNativeBrowserGeometryLayout(
        enabled: true, targetWebContentsId: targetWebContentsId,
        windowContentBounds: bounds, mainRendererFrame: browserContentBounds,
        sidebarFrame: sidebarFrame, browserCardFrame: browserCardFrame,
        toolbarFrame: nil, addressBarFrame: chrome.omniboxSurfaceFrame,
        omniboxSurfaceFrame: chrome.omniboxSurfaceFrame, omniboxActivationFrame: chrome.omniboxActivationFrame,
        splitControlFrame: nil, pwaControlFrame: nil, bookmarkControlFrame: nil,
        siteControlFrame: chrome.siteControlFrame, extensionToolbarFrame: nil,
        terminalControlFrame: nil, diffControlFrame: nil,
        bookmarksFrame: nil, viewportRect: browserCardFrame)
    }

    // Match the explicit React page-popup variant: a flat 33pt origin row,
    // one separator, and no regular browser navigation/action reservations.
    if pagePopup {
      let row = CGRect(x: 0, y: 0, width: bounds.width, height: min(33, bounds.height))
      let chromeHeight = min(34, bounds.height)
      return RadiusNativeBrowserGeometryLayout(
        enabled: true, targetWebContentsId: targetWebContentsId,
        windowContentBounds: bounds, mainRendererFrame: bounds, sidebarFrame: nil,
        browserCardFrame: bounds,
        toolbarFrame: CGRect(x: 0, y: 0, width: bounds.width, height: chromeHeight),
        addressBarFrame: row,
        omniboxSurfaceFrame: CGRect(x: 0, y: 0, width: bounds.width, height: chromeHeight),
        omniboxActivationFrame: row,
        splitControlFrame: nil, pwaControlFrame: nil, bookmarkControlFrame: nil,
        siteControlFrame: CGRect(x: 7, y: max(0, (row.height - 24) / 2),
          width: min(24, max(0, bounds.width - 7)), height: min(24, row.height)),
        extensionToolbarFrame: nil, terminalControlFrame: nil, diffControlFrame: nil,
        bookmarksFrame: nil,
        viewportRect: CGRect(x: 0, y: chromeHeight, width: bounds.width,
          height: max(0, bounds.height - chromeHeight)))
    }

    let toolbarContentHeight = (toolbarVerticalInset * 2) + addressBarHeight
    let bookmarksVisible = input.bookmarksVisible && !pagePopup
    let chromeStackHeight =
      bookmarksVisible
      ? toolbarContentHeight + bookmarksHeight
      : toolbarContentHeight + toolbarBorderHeight
    let toolbarFrame = CGRect(
      x: browserCardFrame.minX,
      y: browserCardFrame.minY,
      width: browserCardFrame.width,
      height: bookmarksVisible ? toolbarContentHeight : chromeStackHeight
    )
    let addressBarFrame = CGRect(
      x: browserCardFrame.minX + outerInset,
      y: browserCardFrame.minY + toolbarVerticalInset,
      width: max(0, browserCardFrame.width - (outerInset * 2)),
      height: addressBarHeight
    )
    let bookmarksFrame =
      bookmarksVisible
      ? CGRect(
        x: browserCardFrame.minX,
        y: browserCardFrame.minY + toolbarContentHeight,
        width: browserCardFrame.width,
        height: bookmarksHeight
      )
      : nil
    let nativeToolbarGeometry = RadiusNativeToolbarGeometryEngine.layout(
      addressBarFrame: addressBarFrame,
      presentation: input,
      includesSidebarToggle: !pagePopup
    )
    let viewportRect = CGRect(
      x: browserCardFrame.minX,
      y: browserCardFrame.minY + chromeStackHeight,
      width: browserCardFrame.width,
      height: max(0, browserCardFrame.height - chromeStackHeight)
    )
    return RadiusNativeBrowserGeometryLayout(
      enabled: true,
      targetWebContentsId: targetWebContentsId,
      windowContentBounds: bounds,
      mainRendererFrame: browserContentBounds,
      sidebarFrame: sidebarFrame,
      browserCardFrame: browserCardFrame,
      toolbarFrame: toolbarFrame,
      addressBarFrame: addressBarFrame,
      omniboxSurfaceFrame: nativeToolbarGeometry.omniboxSurfaceFrame,
      omniboxActivationFrame: nativeToolbarGeometry.omniboxActivationFrame,
      splitControlFrame: nativeSplitControlEnabled && !pagePopup
        ? nativeToolbarGeometry.splitControlFrame
        : nil,
      pwaControlFrame: nativeToolbarGeometry.pwaControlFrame,
      bookmarkControlFrame: nativeToolbarGeometry.bookmarkControlFrame,
      siteControlFrame: nativeToolbarGeometry.siteControlFrame,
      extensionToolbarFrame: nativeToolbarGeometry.extensionToolbarFrame,
      terminalControlFrame: nativeToolbarGeometry.terminalControlFrame,
      diffControlFrame: nativeToolbarGeometry.diffControlFrame,
      bookmarksFrame: bookmarksFrame,
      viewportRect: viewportRect
    )
  }
}

public struct RadiusNativeSplitPaneGeometry: Equatable, Sendable {
  public let cellId: String
  public let tabId: Int
  public let frame: CGRect
  public let focused: Bool

  public init(cellId: String, tabId: Int, frame: CGRect, focused: Bool) {
    self.cellId = cellId
    self.tabId = tabId
    self.frame = frame
    self.focused = focused
  }
}

public struct RadiusNativeBrowserSplitViewportGeometry: Codable, Equatable, Sendable {
  public let cellId: String
  public let tabId: Int
  public let targetWebContentsId: Int
  public let viewportRect: RadiusNativeBrowserGeometryRect

  public init(
    cellId: String,
    tabId: Int,
    targetWebContentsId: Int,
    viewportRect: CGRect
  ) {
    self.cellId = cellId
    self.tabId = tabId
    self.targetWebContentsId = targetWebContentsId
    self.viewportRect = RadiusNativeBrowserGeometryRect(viewportRect)
  }
}

/// The identity-fenced AppKit presentation context for one focused split leaf.
///
/// The semantic snapshot and the independently reconstructed split geometry
/// must name the same focused cell and active tab before native chrome may use
/// either one. This keeps stale renderer publications from painting controls
/// over, or dispatching commands to, a different pane.
public struct RadiusNativeFocusedSplitPaneToolbarContext: Equatable, Sendable {
  public let presentation: RadiusNativeFocusedSplitPaneToolbar
  public let toolbarPresentation: RadiusNativeSinglePaneLayout
  public let pane: RadiusNativeSplitPaneGeometry
  public let showsSidebarToggle: Bool
  public let addressBarFrame: CGRect
  public let navigationFrame: CGRect
  public let toolbarGeometry: RadiusNativeToolbarGeometryLayout
  public let sidebarNavigation: Bool
  public var showsBookmarksBar: Bool { presentation.bookmarksVisible && !sidebarNavigation }

  public init(
    presentation: RadiusNativeFocusedSplitPaneToolbar,
    toolbarPresentation: RadiusNativeSinglePaneLayout,
    pane: RadiusNativeSplitPaneGeometry,
    showsSidebarToggle: Bool,
    addressBarFrame: CGRect,
    navigationFrame: CGRect,
    toolbarGeometry: RadiusNativeToolbarGeometryLayout,
    sidebarNavigation: Bool = false
  ) {
    self.presentation = presentation
    self.toolbarPresentation = toolbarPresentation
    self.pane = pane
    self.showsSidebarToggle = showsSidebarToggle
    self.addressBarFrame = addressBarFrame
    self.navigationFrame = navigationFrame
    self.toolbarGeometry = toolbarGeometry
    self.sidebarNavigation = sidebarNavigation
  }
}

public enum RadiusNativeFocusedSplitPaneToolbarResolver {
  public static func resolveAll(
    presentations: [RadiusNativeFocusedSplitPaneToolbar],
    panes: [RadiusNativeSplitPaneGeometry],
    contentFullscreen: Bool,
    sidebarNavigation: Bool = false
  ) -> [RadiusNativeFocusedSplitPaneToolbarContext] {
    guard !contentFullscreen else { return [] }
    let paneByCellId = Dictionary(uniqueKeysWithValues: panes.map { ($0.cellId, $0) })
    var seenCellIds = Set<String>()
    var seenTabIds = Set<Int>()
    var presentationByCellId: [String: RadiusNativeFocusedSplitPaneToolbar] = [:]
    for presentation in presentations {
      guard presentation.addressBarPresentation.tabId == presentation.tabId,
        !seenCellIds.contains(presentation.cellId),
        !seenTabIds.contains(presentation.tabId),
        let pane = paneByCellId[presentation.cellId],
        pane.tabId == presentation.tabId
      else { continue }
      seenCellIds.insert(presentation.cellId)
      seenTabIds.insert(presentation.tabId)
      presentationByCellId[presentation.cellId] = presentation
    }
    return panes.compactMap { pane in
      guard let presentation = presentationByCellId[pane.cellId] else { return nil }
      return context(presentation: presentation, pane: pane, panes: panes, sidebarNavigation: sidebarNavigation)
    }
  }

  public static func resolve(
    presentation: RadiusNativeFocusedSplitPaneToolbar?,
    panes: [RadiusNativeSplitPaneGeometry],
    activeTabId: Int?,
    contentFullscreen: Bool
  ) -> RadiusNativeFocusedSplitPaneToolbarContext? {
    guard let presentation else { return nil }
    return resolveAll(
      presentations: [presentation],
      panes: panes,
      contentFullscreen: contentFullscreen
    ).first(where: {
      $0.pane.focused && $0.presentation.tabId == activeTabId
    })
  }

  private static func context(
    presentation: RadiusNativeFocusedSplitPaneToolbar,
    pane: RadiusNativeSplitPaneGeometry,
    panes: [RadiusNativeSplitPaneGeometry],
    sidebarNavigation: Bool = false
  ) -> RadiusNativeFocusedSplitPaneToolbarContext {
    let showsSidebarToggle = !sidebarNavigation && panes.first?.cellId == pane.cellId
    let addressBarFrame = RadiusNativeSplitPaneChromeGeometry.addressBarFrame(
      paneFrame: pane.frame
    )
    let toolbarPresentation = RadiusNativeSinglePaneLayout(
      layoutRevision: presentation.presentationRevision,
      enabled: true,
      targetWebContentsId: presentation.tabId,
      bookmarksVisible: false,
      extensionToolbarVisible: presentation.extensionToolbarVisible,
      extensionActions: presentation.extensionActions,
      terminalActionVisible: presentation.terminalActionVisible,
      terminalActionEnabled: presentation.terminalActionEnabled,
      diffActionVisible: presentation.diffActionVisible,
      diffActionEnabled: presentation.diffActionEnabled,
      pwaInstallActionVisible: presentation.pwaInstallActionVisible,
      pwaInstallActionEnabled: presentation.pwaInstallActionEnabled,
      pwaInstallAppName: presentation.pwaInstallAppName,
      bookmarkActionVisible: presentation.bookmarkActionVisible,
      bookmarkActionEnabled: presentation.bookmarkActionEnabled,
      bookmarkActionBookmarked: presentation.bookmarkActionBookmarked,
      permissionPromptHost: presentation.permissionPromptHost,
      permissionPromptId: presentation.permissionPromptId,
      permissionPromptKind: presentation.permissionPromptKind,
      siteMenuVisible: presentation.siteMenuVisible,
      siteActionEnabled: presentation.siteActionEnabled,
      siteActionMenuOpen: presentation.siteActionMenuOpen,
      siteActionPrivateBrowsing: presentation.siteActionPrivateBrowsing
    )
    return RadiusNativeFocusedSplitPaneToolbarContext(
      presentation: presentation,
      toolbarPresentation: toolbarPresentation,
      pane: pane,
      showsSidebarToggle: showsSidebarToggle,
      addressBarFrame: addressBarFrame,
      navigationFrame: sidebarNavigation ? CGRect(x: addressBarFrame.minX, y: addressBarFrame.midY - 14, width: 60, height: 28) : RadiusNativeNavigationChromeGeometry.frame(
        addressBarFrame: addressBarFrame,
        includesSidebarToggle: showsSidebarToggle
      ),
      toolbarGeometry: sidebarNavigation ? RadiusNativeSidebarBrowserGeometry.splitToolbar(address: addressBarFrame, close: presentation.closeSplitVisible) : RadiusNativeToolbarGeometryEngine.layout(
        addressBarFrame: addressBarFrame,
        presentation: toolbarPresentation,
        includesSidebarToggle: showsSidebarToggle,
        closeSplitVisible: presentation.closeSplitVisible,
        trailingOccupancy: RadiusNativeToolbarTrailingOccupancy(
          extensionActionCount: presentation.trailingExtensionActionCount,
          terminalActionVisible: presentation.trailingTerminalActionVisible,
          diffActionVisible: presentation.trailingDiffActionVisible,
          closeSplitVisible: presentation.trailingCloseSplitVisible
        )
      ),
      sidebarNavigation: sidebarNavigation
    )
  }
}

/// Reconstructs the leading toolbar region inside one split-pane leaf without
/// depending on DOM measurements. The pane frame includes the one-point cell
/// border; the React compatibility toolbar then contributes six points of
/// horizontal padding and three points of vertical padding.
public enum RadiusNativeSplitPaneChromeGeometry {
  public static let cellBorderWidth: CGFloat = 1
  public static let toolbarHorizontalInset: CGFloat = 6
  public static let toolbarVerticalInset: CGFloat = 3
  public static let addressBarHeight: CGFloat = 31

  public static func addressBarFrame(paneFrame: CGRect) -> CGRect {
    let xInset = cellBorderWidth + toolbarHorizontalInset
    let yInset = cellBorderWidth + toolbarVerticalInset
    return CGRect(
      x: paneFrame.minX + xInset,
      y: paneFrame.minY + yInset,
      width: max(0, paneFrame.width - (xInset * 2)),
      height: min(addressBarHeight, max(0, paneFrame.height - (yInset * 2)))
    )
  }

  public static func bookmarksFrame(paneFrame: CGRect) -> CGRect {
    let contentFrame = paneFrame.insetBy(dx: cellBorderWidth, dy: cellBorderWidth)
    let toolbarContentHeight =
      (RadiusNativeBrowserGeometryEngine.toolbarVerticalInset * 2)
      + RadiusNativeBrowserGeometryEngine.addressBarHeight
    return CGRect(
      x: contentFrame.minX,
      y: contentFrame.minY + toolbarContentHeight,
      width: max(0, contentFrame.width),
      height: RadiusNativeBrowserGeometryEngine.bookmarksHeight
    )
  }
}

/// Produces the complete AppKit-authored Chromium viewport set for the active
/// split. A partial set is never returned: one stale identity or unsupported
/// pane releases native viewport ownership for the whole split so the DOM
/// remains the sole fallback geometry authority.
public enum RadiusNativeSplitViewportGeometryEngine {
  public static func layout(
    panes: [RadiusNativeSplitPaneGeometry],
    toolbarContexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    contentFullscreen: Bool
  ) -> [RadiusNativeBrowserSplitViewportGeometry] {
    guard !contentFullscreen, panes.count >= 2, toolbarContexts.count == panes.count else {
      return []
    }
    var contextByCellId: [String: RadiusNativeFocusedSplitPaneToolbarContext] = [:]
    for context in toolbarContexts {
      guard contextByCellId[context.pane.cellId] == nil else { return [] }
      contextByCellId[context.pane.cellId] = context
    }

    let toolbarContentHeight =
      (RadiusNativeBrowserGeometryEngine.toolbarVerticalInset * 2)
      + RadiusNativeBrowserGeometryEngine.addressBarHeight
    var seenTabIds = Set<Int>()
    var result: [RadiusNativeBrowserSplitViewportGeometry] = []
    for pane in panes {
      guard
        let context = contextByCellId[pane.cellId],
        context.pane == pane,
        context.presentation.tabId == pane.tabId,
        context.presentation.viewportHostingEligible,
        !seenTabIds.contains(pane.tabId)
      else { return [] }
      seenTabIds.insert(pane.tabId)
      let chromeStackHeight = context.showsBookmarksBar
        ? toolbarContentHeight + RadiusNativeBrowserGeometryEngine.bookmarksHeight
        : toolbarContentHeight + RadiusNativeBrowserGeometryEngine.toolbarBorderHeight
      let contentFrame = pane.frame.insetBy(
        dx: RadiusNativeSplitPaneChromeGeometry.cellBorderWidth,
        dy: RadiusNativeSplitPaneChromeGeometry.cellBorderWidth
      )
      let viewportRect = CGRect(
        x: contentFrame.minX,
        y: contentFrame.minY + chromeStackHeight,
        width: max(0, contentFrame.width),
        height: max(0, contentFrame.height - chromeStackHeight)
      )
      result.append(RadiusNativeBrowserSplitViewportGeometry(
        cellId: pane.cellId,
        tabId: pane.tabId,
        targetWebContentsId: pane.tabId,
        viewportRect: viewportRect
      ))
    }
    return result
  }
}

public struct RadiusNativeSplitDividerGeometry: Equatable, Sendable {
  public let splitId: String
  public let beforeIndex: Int
  public let axis: RadiusNativeSplitAxis
  public let frame: CGRect
  public let sizes: [Double]
  public let flexSpaceLength: CGFloat
}

public struct RadiusNativeSplitGeometryLayout: Equatable, Sendable {
  public let panes: [RadiusNativeSplitPaneGeometry]
  public let dividers: [RadiusNativeSplitDividerGeometry]
}

/// Reconstructs the renderer split tree from the authoritative native layout.
///
/// These constants intentionally encode the current visual axioms rather than
/// reading DOM coordinates: the browser card already supplies the outer margin,
/// so outer panes align with its four edges. Only edges facing a divider
/// receive the additional per-pane inset.
/// The Electron-owned split tree and sizes remain authoritative; AppKit owns
/// the resulting presentation geometry.
public enum RadiusNativeSplitPaneGeometryEngine {
  public static let browserFrameInset: CGFloat = 0
  public static let childInset: CGFloat = 3
  public static let resizeLaneLength: CGFloat = 8

  public static func layout(
    browserCardFrame: CGRect?,
    splitLayout: RadiusNativeTabLayout,
    activeTabId: Int? = nil,
    sizeOverrides: [String: [Double]] = [:]
  ) -> [RadiusNativeSplitPaneGeometry] {
    layoutWithDividers(
      browserCardFrame: browserCardFrame,
      splitLayout: splitLayout,
      activeTabId: activeTabId,
      sizeOverrides: sizeOverrides
    ).panes
  }

  public static func layoutWithDividers(
    browserCardFrame: CGRect?,
    splitLayout: RadiusNativeTabLayout,
    activeTabId: Int? = nil,
    sizeOverrides: [String: [Double]] = [:]
  ) -> RadiusNativeSplitGeometryLayout {
    guard
      let browserCardFrame,
      let activeSlot = activeSlot(in: splitLayout, activeTabId: activeTabId),
      activeSlot.root.tabIds.count > 1
    else {
      return RadiusNativeSplitGeometryLayout(panes: [], dividers: [])
    }

    let outerBounds = inset(browserCardFrame, by: browserFrameInset)
    return layoutNode(
      node: activeSlot.root,
      in: outerBounds,
      outerBounds: outerBounds,
      activeTabId: activeTabId,
      sizeOverrides: sizeOverrides
    )
  }

  private static func activeSlot(in layout: RadiusNativeTabLayout, activeTabId: Int?) -> RadiusNativeTabSlot? {
    // Selection can advance before the remembered layout focus/slot does. Use
    // the same native active identity as the sidebar and close-tab command.
    if let activeTabId {
      return layout.slots.first(where: { $0.root.tabIds.contains(activeTabId) })
    }
    if let activeSlotId = layout.activeSlotId,
      let activeSlot = layout.slots.first(where: { $0.id == activeSlotId })
    {
      return activeSlot
    }
    return layout.slots.first
  }

  private static func layoutNode(
    node: RadiusNativeTabSlotNode,
    in frame: CGRect,
    outerBounds: CGRect,
    activeTabId: Int?,
    sizeOverrides: [String: [Double]]
  ) -> RadiusNativeSplitGeometryLayout {
    switch node {
    case .leaf(let id, let tabId):
      return RadiusNativeSplitGeometryLayout(
        panes: [RadiusNativeSplitPaneGeometry(
          cellId: id,
          tabId: tabId,
          // Inset each visible pane once, not each level of the split tree.
          // Branch padding would shift a nested stack away from its neighbor
          // and make the divider gaps grow with nesting depth.
          frame: paneFrame(frame, outerBounds: outerBounds),
          focused: tabId == activeTabId
        )],
        dividers: []
      )
    case .split(let id, let axis, let children, let sizes):
      guard !children.isEmpty else {
        return RadiusNativeSplitGeometryLayout(panes: [], dividers: [])
      }
      let effectiveSizes = sizeOverrides[id] ?? sizes
      let weights = normalizedWeights(effectiveSizes, count: children.count)
      let sourceSizes = resolvedSizes(effectiveSizes, count: children.count)
      let dividerTotal = resizeLaneLength * CGFloat(max(0, children.count - 1))
      let totalLength = axis == .horizontal ? frame.width : frame.height
      let availableLength = max(0, totalLength - dividerTotal)
      var cursor = axis == .horizontal ? frame.minX : frame.minY
      var panes: [RadiusNativeSplitPaneGeometry] = []
      var dividers: [RadiusNativeSplitDividerGeometry] = []

      for index in children.indices {
        let childLength: CGFloat
        if index == children.index(before: children.endIndex) {
          let maxEdge = axis == .horizontal ? frame.maxX : frame.maxY
          childLength = max(0, maxEdge - cursor)
        } else {
          childLength = availableLength * weights[index]
        }
        let childFrame = axis == .horizontal
          ? CGRect(x: cursor, y: frame.minY, width: childLength, height: frame.height)
          : CGRect(x: frame.minX, y: cursor, width: frame.width, height: childLength)
        let childLayout = layoutNode(
          node: children[index],
          in: childFrame,
          outerBounds: outerBounds,
          activeTabId: activeTabId,
          sizeOverrides: sizeOverrides
        )
        panes.append(contentsOf: childLayout.panes)
        dividers.append(contentsOf: childLayout.dividers)
        if index < children.index(before: children.endIndex) {
          let dividerFrame = axis == .horizontal
            ? CGRect(
              x: childFrame.maxX,
              y: frame.minY,
              width: resizeLaneLength,
              height: frame.height
            )
            : CGRect(
              x: frame.minX,
              y: childFrame.maxY,
              width: frame.width,
              height: resizeLaneLength
            )
          dividers.append(
            RadiusNativeSplitDividerGeometry(
              splitId: id,
              beforeIndex: index,
              axis: axis,
              frame: dividerFrame,
              sizes: sourceSizes,
              flexSpaceLength: availableLength
            )
          )
        }
        cursor += childLength + resizeLaneLength
      }
      return RadiusNativeSplitGeometryLayout(panes: panes, dividers: dividers)
    }
  }

  static func paneFrame(_ frame: CGRect, outerBounds: CGRect) -> CGRect {
    let inner = inset(frame, by: childInset)
    let left = frame.minX == outerBounds.minX ? frame.minX : inner.minX
    let right = abs(frame.maxX - outerBounds.maxX) < 0.000001 ? outerBounds.maxX : inner.maxX
    let top = frame.minY == outerBounds.minY ? frame.minY : inner.minY
    let bottom = frame.maxY == outerBounds.maxY ? frame.maxY : inner.maxY
    return CGRect(x: left, y: top, width: right - left, height: bottom - top)
  }

  private static func resolvedSizes(_ sizes: [Double]?, count: Int) -> [Double] {
    guard count > 0 else { return [] }
    guard
      let sizes,
      sizes.count == count,
      sizes.allSatisfy({ $0.isFinite && $0 > 0 })
    else { return Array(repeating: 1 / Double(count), count: count) }
    return sizes
  }

  private static func normalizedWeights(_ sizes: [Double]?, count: Int) -> [CGFloat] {
    let candidates = resolvedSizes(sizes, count: count).map { CGFloat($0) }
    let sum = candidates.reduce(0, +)
    if sum <= 0 {
      return Array(repeating: 1 / CGFloat(count), count: count)
    }
    return candidates.map { $0 / sum }
  }

  private static func inset(_ frame: CGRect, by amount: CGFloat) -> CGRect {
    let horizontalInset = min(amount, frame.width / 2)
    let verticalInset = min(amount, frame.height / 2)
    return CGRect(
      x: frame.minX + horizontalInset,
      y: frame.minY + verticalInset,
      width: max(0, frame.width - (horizontalInset * 2)),
      height: max(0, frame.height - (verticalInset * 2))
    )
  }
}
