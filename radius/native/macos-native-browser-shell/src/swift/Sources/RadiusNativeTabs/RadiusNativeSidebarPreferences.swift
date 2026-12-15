import Foundation

/// AppKit-owned presentation preferences for the native sidebar.
///
/// These values never describe committed browser structure. They can change
/// immediately during native interaction without creating a competing tab or
/// workspace model.
public struct RadiusNativeSidebarPresentationState: Equatable, Sendable {
  public static let projectsSectionID = "pinned-tab-groups"

  public var sidebarCollapsed: Bool
  public var sidebarWidth: Double
  public var collapsedSectionIDs: Set<String>

  public init(
    sidebarCollapsed: Bool = false,
    sidebarWidth: Double,
    collapsedSectionIDs: Set<String> = []
  ) {
    self.sidebarCollapsed = sidebarCollapsed
    self.sidebarWidth = sidebarWidth
    self.collapsedSectionIDs = collapsedSectionIDs
  }

  public var projectsCollapsed: Bool {
    collapsedSectionIDs.contains(Self.projectsSectionID)
  }

  public mutating func toggleSection(_ sectionID: String) {
    // Project sections no longer have a header row to collapse from; only the
    // top-level Projects list collapses. Each project group still collapses.
    guard sectionID == Self.projectsSectionID else { return }
    if collapsedSectionIDs.contains(sectionID) {
      collapsedSectionIDs.remove(sectionID)
    } else {
      collapsedSectionIDs.insert(sectionID)
    }
  }

  public func clamped(minimumWidth: Double, maximumWidth: Double) -> Self {
    let maximum = max(0, maximumWidth)
    let minimum = min(maximum, max(0, minimumWidth))
    var result = self
    result.sidebarWidth = min(maximum, max(minimum, sidebarWidth))
    result.collapsedSectionIDs = Self.sanitizeSectionIDs(collapsedSectionIDs)
    return result
  }

  public static func seed(
    from state: RadiusNativeBrowserShellState,
    maximumWidth: Double
  ) -> Self {
    var collapsedSectionIDs = Set(
      state.tabSections.lazy.filter(\.collapsed).map(\.id)
    )
    if state.projectsCollapsed {
      collapsedSectionIDs.insert(projectsSectionID)
    }
    return RadiusNativeSidebarPresentationState(
      sidebarCollapsed: state.sidebarCollapsed,
      sidebarWidth: state.sidebarWidth,
      collapsedSectionIDs: collapsedSectionIDs
    ).clamped(
      minimumWidth: state.sidebarMinimumWidth,
      maximumWidth: maximumWidth
    )
  }

  public func applying(to state: RadiusNativeBrowserShellState) -> RadiusNativeBrowserShellState {
    RadiusNativeBrowserShellState(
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
      privateWindow: state.privateWindow,
      pagePopup: state.pagePopup,
      chatTextColor: state.chatTextColor,
      sidebarCollapsed: sidebarCollapsed,
      activeTabId: state.activeTabId,
      sidebarWidth: sidebarWidth,
      sidebarMinimumWidth: state.sidebarMinimumWidth,
      contentFullscreen: state.contentFullscreen,
      singlePaneLayout: state.singlePaneLayout,
      splitPaneToolbars: state.splitPaneToolbars,
      focusedSplitPaneToolbar: state.focusedSplitPaneToolbar,
      addressBarPresentation: state.addressBarPresentation,
      nativeSplitControlEnabled: state.nativeSplitControlEnabled,
      projectsCollapsed: projectsCollapsed,
      tabs: state.tabs,
      tabGroups: state.tabGroups,
      tabSections: state.tabSections.map { section in
        RadiusNativeTabSection(
          id: section.id,
          title: section.title,
          groupIds: section.groupIds,
          rootPath: section.rootPath,
          collapsed: false
        )
      },
      splitLayout: state.splitLayout
    )
  }

  fileprivate static func sanitizeSectionIDs<S: Sequence>(_ values: S) -> Set<String>
  where S.Element == String {
    // Drops collapse state saved by builds that still drew project section
    // headers; such a section would otherwise stay hidden with no control.
    Set(values.lazy.filter { $0 == projectsSectionID })
  }
}

/// Publishes AppKit's effective width to temporary layout consumers without
/// requiring the renderer to echo that value back through the shell snapshot.
struct RadiusNativeSidebarLayoutReservationRelay {
  private(set) var lastPublishedWidth: Double?

  init(initialWidth: Double? = nil) {
    lastPublishedWidth = initialWidth
  }

  mutating func nextWidth(_ width: Double) -> Double? {
    guard lastPublishedWidth.map({ abs($0 - width) >= 0.5 }) ?? true else {
      return nil
    }
    lastPublishedWidth = width
    return width
  }
}

/// Versioned UserDefaults persistence for presentation-only sidebar state.
/// The first native load imports the values carried by the legacy renderer
/// snapshot, after which Swift is authoritative.
final class RadiusNativeSidebarPreferenceStore {
  static let standard = configured(environment: ProcessInfo.processInfo.environment)

  /// Isolated app launches need an explicit preference namespace: changing
  /// Electron's userData/HOME does not scope Foundation's standard defaults.
  /// Production keeps its existing domain unless its host opts into a suite.
  static func configured(
    environment: [String: String],
    fallback: UserDefaults = .standard
  ) -> RadiusNativeSidebarPreferenceStore {
    guard let suite = environment["RADIUS_NATIVE_SIDEBAR_PREFERENCE_SUITE"], !suite.isEmpty else {
      return RadiusNativeSidebarPreferenceStore(defaults: fallback)
    }
    guard let defaults = UserDefaults(suiteName: suite) else {
      preconditionFailure("Cannot open the configured native sidebar preference suite")
    }
    return RadiusNativeSidebarPreferenceStore(defaults: defaults)
  }

  private let defaults: UserDefaults
  private let keyPrefix: String

  init(
    defaults: UserDefaults,
    keyPrefix: String = "radius.native-sidebar.presentation"
  ) {
    self.defaults = defaults
    self.keyPrefix = keyPrefix
  }

  func load(
    seed: RadiusNativeSidebarPresentationState,
    minimumWidth: Double,
    maximumWidth: Double
  ) -> RadiusNativeSidebarPresentationState {
    let normalizedSeed = seed.clamped(
      minimumWidth: minimumWidth,
      maximumWidth: maximumWidth
    )
    let storedVersion = defaults.integer(forKey: versionKey)
    guard storedVersion >= 1 else {
      save(normalizedSeed)
      return normalizedSeed
    }

    let storedCollapsed = storedVersion >= 2
      ? (defaults.object(forKey: collapsedKey) as? NSNumber)?.boolValue
        ?? normalizedSeed.sidebarCollapsed
      : normalizedSeed.sidebarCollapsed
    let storedWidth =
      (defaults.object(forKey: widthKey) as? NSNumber)?.doubleValue
      ?? normalizedSeed.sidebarWidth
    let storedSections =
      defaults.stringArray(forKey: collapsedSectionsKey)
      ?? Array(normalizedSeed.collapsedSectionIDs)
    let result = RadiusNativeSidebarPresentationState(
      sidebarCollapsed: storedCollapsed,
      sidebarWidth: storedWidth,
      collapsedSectionIDs: RadiusNativeSidebarPresentationState.sanitizeSectionIDs(storedSections)
    ).clamped(minimumWidth: minimumWidth, maximumWidth: maximumWidth)
    if storedVersion < 2 { save(result) }
    return result
  }

  func save(_ state: RadiusNativeSidebarPresentationState) {
    defaults.set(2, forKey: versionKey)
    defaults.set(state.sidebarCollapsed, forKey: collapsedKey)
    defaults.set(state.sidebarWidth, forKey: widthKey)
    defaults.set(state.collapsedSectionIDs.sorted(), forKey: collapsedSectionsKey)
  }

  private var versionKey: String { "\(keyPrefix).version" }
  private var collapsedKey: String { "\(keyPrefix).collapsed" }
  private var widthKey: String { "\(keyPrefix).width" }
  private var collapsedSectionsKey: String { "\(keyPrefix).collapsed-section-ids" }
}
