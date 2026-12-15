/// Semantic SF Symbols for the shared browser command registry. Keep this map
/// explicit: the TypeScript catalog test checks every registered command against
/// it, and native tests load every symbol on macOS. All symbols support macOS 13.
/// Choose by command identity, never by a user-editable label or search query.
enum RadiusNativeActionIcons {
  static let symbolsByActionID: [String: String] = [
    "actions.open": "list.bullet",
    "app.open-config": "doc.badge.gearshape",
    "app.open-settings": "gearshape",
    "app.new-incognito-window": "eye.slash",
    "app.close-window": "xmark.rectangle",
    "help.contact": "ellipsis.bubble",
    "help.shortcuts": "keyboard",

    "tabs.new": "plus.rectangle.on.rectangle",
    "tabs.new-in-active-group": "folder.badge.plus",
    "tabs.close": "xmark.square",
    "tabs.reopen-closed": "arrow.uturn.backward",
    "tabs.reload": "arrow.clockwise",
    "tabs.reload-bypass-cache": "arrow.clockwise.circle",
    // Plain arrows switch tabs; boxed arrows move tabs; chevrons navigate pages.
    "tabs.previous": "arrow.left",
    "tabs.next": "arrow.right",
    "tabs.move-left": "arrow.left.square",
    "tabs.move-right": "arrow.right.square",
    "tabs.select-1": "1.square",
    "tabs.select-2": "2.square",
    "tabs.select-3": "3.square",
    "tabs.select-4": "4.square",
    "tabs.select-5": "5.square",
    "tabs.select-6": "6.square",
    "tabs.select-7": "7.square",
    "tabs.select-8": "8.square",
    // Cmd+9 means last tab, not necessarily the ninth tab.
    "tabs.select-9": "arrow.right.to.line",
    "tabs.split": "rectangle.split.2x1",
    "tabs.split-left": "rectangle.lefthalf.filled",
    "tabs.split-right": "rectangle.righthalf.filled",
    "tabs.split-down": "rectangle.split.1x2",
    "tabs.focus-previous-pane": "arrowtriangle.left.square",
    "tabs.focus-next-pane": "arrowtriangle.right.square",
    "tabs.focus-pane-above": "arrow.up.square",
    "tabs.focus-pane-below": "arrow.down.square",
    "tabs.search": "rectangle.stack",
    "worktrees.new": "arrow.triangle.branch",
    "sidebar.toggle": "sidebar.left",
    "spaces.previous": "chevron.left.2",
    "spaces.next": "chevron.right.2",

    "terminal.new": "terminal",
    "terminal.split-down": "rectangle.bottomhalf.filled",
    "chat.new": "bubble.left",
    "chat.split-with-page": "text.bubble",
    "chat.focus-composer": "square.and.pencil",
    "chat.attach-project": "folder",
    "chat.copy-branch": "doc.on.clipboard",
    "chat.model-picker": "cpu",
    "chat.effort-picker": "brain",
    "chat.speed-toggle": "hare",
    "chat.provider-previous": "chevron.up.circle",
    "chat.provider-next": "chevron.down.circle",
    "chat.model-select-1": "1.circle",
    "chat.model-select-2": "2.circle",
    "chat.model-select-3": "3.circle",
    "chat.model-select-4": "4.circle",
    "chat.model-select-5": "5.circle",
    "chat.model-select-6": "6.circle",
    "chat.model-select-7": "7.circle",
    "chat.model-select-8": "8.circle",
    "chat.model-select-9": "9.circle",

    "nav.back": "chevron.left",
    "nav.forward": "chevron.right",
    "nav.stop": "xmark",
    "page.find": "doc.text.magnifyingglass",
    "page.find-next": "chevron.down",
    "page.find-prev": "chevron.up",
    "page.zoom-in": "plus.magnifyingglass",
    "page.zoom-out": "minus.magnifyingglass",
    "page.zoom-reset": "1.magnifyingglass",
    "address-bar.focus": "character.cursor.ibeam",
    "bookmark.toggle": "bookmark",
    "history.open": "clock.arrow.circlepath",
    "dev-tools.toggle": "curlybraces",
    "dev-tools.toggle-rampart-preview": "eye.circle",
    "theme.toggle": "circle.lefthalf.filled",

    // Same operation, different destinations: do not invent nine meanings for
    // person badges (checkmark, warning, etc.). The label identifies the slot.
    "profiles.switch-1": "person.crop.circle",
    "profiles.switch-2": "person.crop.circle",
    "profiles.switch-3": "person.crop.circle",
    "profiles.switch-4": "person.crop.circle",
    "profiles.switch-5": "person.crop.circle",
    "profiles.switch-6": "person.crop.circle",
    "profiles.switch-7": "person.crop.circle",
    "profiles.switch-8": "person.crop.circle",
    "profiles.switch-9": "person.crop.circle",
  ]

  static func symbol(for actionID: String?) -> String {
    guard let actionID else { return "command" }
    if let symbol = symbolsByActionID[actionID] { return symbol }
    // All current custom actions open a URL. Their labels are not icon names.
    if actionID.hasPrefix("custom.") { return "link" }
    // Defensive compatibility fallback only; built-ins may never rely on it.
    return "command"
  }
}
