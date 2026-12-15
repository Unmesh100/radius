import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Real native views in an unshown, test-owned window. No desktop capture,
/// browser profile, global input, or native tab-model mutation is involved.
final class RadiusNativeGroupHeaderSpacingTests: XCTestCase {
  private final class Canvas: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(calibratedRed: 0.83, green: 0.87, blue: 0.94, alpha: 1).setFill()
      bounds.fill()
    }
  }

  @MainActor func testAttachedGroupFolderAndContainerAlignWithOrdinaryRow() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 266, height: 360),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 266, height: 360))
    window.contentView = canvas
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "RadiusGroupEdgeTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let group = RadiusNativeTabGroup(id: "aligned", name: "Radius", tabIds: [1], projectId: "owned-project")
    let state = RadiusNativeBrowserShellState(shellId: "group-edges", activeTabId: 1, sidebarWidth: 266,
      tabs: [.init(tabId: 1, title: "New Chat", active: true), .init(tabId: 2, title: "Ordinary tab")], tabGroups: [group],
      tabSections: [.init(id: "project", title: "Radius", groupIds: [group.id])])
    var commands: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { commands.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    @MainActor func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let views = descendants(canvas)
    let rows = views.compactMap { $0 as? RadiusNativeTabRowView }
    let headerRow = try XCTUnwrap(rows.first { $0.item.kind == .groupHeader })
    let normal = try XCTUnwrap(rows.first { $0.item.kind == .tab && $0.item.groupId == nil })
    let child = try XCTUnwrap(rows.first { $0.item.kind == .tab && $0.item.groupId == group.id })
    let header = try XCTUnwrap(descendants(headerRow).compactMap { $0 as? RadiusNativeGroupHeaderView }.first)
    let folder = try XCTUnwrap(header.accessibleControls.first)
    header.layoutSubtreeIfNeeded(); folder.layoutSubtreeIfNeeded()
    let headerRect = headerRow.convert(headerRow.bounds, to: canvas)
    let normalRect = normal.convert(normal.bounds, to: canvas)
    XCTAssertEqual(headerRect.minX, normalRect.minX)
    XCTAssertEqual(headerRect.maxX, normalRect.maxX)
    let normalIcon = RadiusTabChromeLayoutEngine.layout(bounds: normal.bounds, variant: .normal).iconFrame
    XCTAssertEqual(folder.convert(folder.bounds, to: canvas).midX, normal.convert(normalIcon, to: canvas).midX)
    XCTAssertEqual(headerRect.maxX-child.convert(child.bounds, to: canvas).maxX, 6)
    // No section header row: the project's `…` menu sits in the folder row,
    // one column left of New Chat, with disclosure beside the title.
    XCTAssertFalse(views.contains {
      $0.accessibilityIdentifier() == "radius.native-shell.section.section:project.new-worktree"
    })
    XCTAssertEqual(header.accessibleControls.count, 4)
    let disclosure = header.accessibleControls[1]
    XCTAssertEqual(disclosure.alphaValue, 0)
    let menu = try XCTUnwrap(header.accessibleControls[2] as? RadiusNativeSidebarActionButton)
    XCTAssertTrue(menu === header.projectMenu)
    XCTAssertEqual(menu.accessibilityLabel(), "Project settings for Radius")
    let newChat = try XCTUnwrap(header.accessibleControls.last)
    header.mouseEntered(with: NSEvent())
    XCTAssertEqual(newChat.convert(newChat.bounds, to: canvas).midX - menu.convert(menu.bounds, to: canvas).midX,
      RadiusNativeProjectSectionControls.actionCenterSpacing, accuracy: 0.001)
    XCTAssertEqual(newChat.convert(newChat.bounds, to: canvas).midX, headerRect.maxX - 18, accuracy: 0.001)
    XCTAssertEqual(newChat.frame.size, CGSize(width: 22, height: 22))
    XCTAssertLessThanOrEqual(disclosure.frame.maxX + 2, menu.frame.minX)
    XCTAssertTrue(header.hitTest(disclosure.convert(.init(x: disclosure.bounds.midX, y: disclosure.bounds.midY), to: headerRow)) === disclosure)
    XCTAssertTrue(header.hitTest(menu.convert(.init(x: menu.bounds.midX, y: menu.bounds.midY), to: headerRow)) === menu)
    // Hit target moves with the glyph, and still dispatches the same command.
    XCTAssertTrue(header.hitTest(folder.convert(.init(x: folder.bounds.midX, y: folder.bounds.midY), to: headerRow)) === folder)
    if let directory = ProcessInfo.processInfo.environment["RADIUS_GROUP_EDGE_IMAGES"] {
      let top = headerRect.minY - 8
      let crop = CGRect(x: 0, y: top, width: 266, height: normalRect.maxY-top+8)
      for scale in [1, 2] {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
          pixelsWide: Int(crop.width)*scale, pixelsHigh: Int(crop.height)*scale,
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = crop.size
        canvas.cacheDisplay(in: crop, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: URL(fileURLWithPath: directory).appendingPathComponent("group-edges-\(scale)x.png"), options: .withoutOverwriting)
      }
    }
    menu.performClick(nil)
    XCTAssertEqual(commands.last?["action"] as? String, "open-section-context-menu")
    XCTAssertEqual(commands.last?["sectionId"] as? String, "project")
    XCTAssertEqual(commands.last?["collapsed"] as? Bool, false)
    folder.performClick(nil)
    XCTAssertEqual(commands.last?["action"] as? String, "group-command")
    XCTAssertEqual(commands.last?["command"] as? String, "toggle-collapsed")
    XCTAssertEqual(commands.last?["groupId"] as? String, group.id)
    XCTAssertFalse(window.isVisible)
  }

  @MainActor func testProjectSettingsAndNewChatUseMatchingBackgrounds() throws {
    let header = RadiusNativeGroupHeaderView(rasterizer: RadiusNativeGroupFaviconRasterizer())
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 266, height: 34),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = header
    let group = RadiusNativeTabGroup(id: "group", name: "Radius", tabIds: [1], projectId: "project")
    for dark in [false, true] {
      header.apply(.init(group: group, collapsed: false, preview: .init(), projectMenuSectionID: "section"),
        dark: dark, rowFocused: false, dragging: false, draggingFromThisGroup: false,
        reducedMotion: true, appearance: .radiusDefaults)
      header.layoutSubtreeIfNeeded()
      header.mouseEntered(with: NSEvent())
      let menu = header.projectMenu
      let newChat = try XCTUnwrap(header.accessibleControls.last)
      menu.mouseEntered(with: NSEvent())
      newChat.mouseEntered(with: NSEvent())
      let hover = try XCTUnwrap(newChat.layer?.backgroundColor)
      XCTAssertGreaterThan(hover.alpha, 0)
      XCTAssertEqual(menu.layer?.backgroundColor, hover)
      menu.highlight(true)
      newChat.highlight(true)
      XCTAssertEqual(menu.layer?.backgroundColor, newChat.layer?.backgroundColor)
      menu.highlight(false)
      newChat.highlight(false)
      menu.mouseExited(with: NSEvent())
      newChat.mouseExited(with: NSEvent())
      XCTAssertEqual(menu.layer?.backgroundColor?.alpha, 0)
      XCTAssertEqual(newChat.layer?.backgroundColor?.alpha, 0)
    }
  }

  @MainActor func testGroupCloseAndProjectNewTabShareAlignmentAndKeepTheirCommands() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 360, height: 96),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 360, height: 96))
    window.contentView = canvas
    let rasterizer = RadiusNativeGroupFaviconRasterizer()
    let plain = RadiusNativeGroupHeaderView(rasterizer: rasterizer)
    let project = RadiusNativeGroupHeaderView(rasterizer: rasterizer)
    canvas.addSubview(plain); canvas.addSubview(project)
    var commands: [RadiusNativeGroupCommand] = []
    plain.onCommand = { commands.append($0) }
    project.onCommand = { commands.append($0) }
    for dark in [false, true] {
      for collapsed in [false, true] {
        for (index, header) in [plain, project].enumerated() {
          let group = RadiusNativeTabGroup(id: "alignment-\(index)", name: "Group", tabIds: [1, 2],
            projectId: index == 1 ? "owned-project" : nil)
          header.apply(.init(group: group, collapsed: collapsed, preview: .init()), dark: dark,
            rowFocused: false, dragging: false, draggingFromThisGroup: false,
            reducedMotion: true, appearance: .radiusDefaults)
        }
        for width: CGFloat in [180, 220, 248, 266, 360] {
          for (index, header) in [plain, project].enumerated() {
            header.frame = .init(x: 8, y: 8 + CGFloat(index) * 40, width: width - 10, height: 34)
            header.layoutSubtreeIfNeeded()
            header.mouseEntered(with: NSEvent())
            let action = try XCTUnwrap(header.accessibleControls.last)
            XCTAssertEqual(action.frame.maxX, header.bounds.maxX - 7)
            XCTAssertEqual(action.frame.size, CGSize(width: 22, height: 22))
            XCTAssertEqual(action.alphaValue, 1)
            let point = action.convert(CGPoint(x: action.bounds.maxX - 1, y: action.bounds.midY), to: canvas)
            XCTAssertTrue(header.hitTest(point) === action, "The moved right edge must remain clickable")
            XCTAssertEqual(action.accessibilityLabel(), index == 0 ? "Close tab group" : "New tab in project group")
          }
          let close = try XCTUnwrap(plain.accessibleControls.last)
          let newTab = try XCTUnwrap(project.accessibleControls.last)
          XCTAssertEqual(close.convert(close.bounds, to: canvas).midX,
            newTab.convert(newTab.bounds, to: canvas).midX, accuracy: 0.001)
        }
      }
    }
    plain.accessibleControls.last?.performClick(nil)
    project.accessibleControls.last?.performClick(nil)
    XCTAssertEqual(commands, [.closeGroup, .newTabInGroup])
    XCTAssertFalse(window.isVisible)
  }

  @MainActor func testVisibleHeaderActionsAndHitTargetsKeepTheirInsetsOnResize() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 266, height: 134),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 266, height: 134))
    window.contentView = canvas
    let rasterizer = RadiusNativeGroupFaviconRasterizer()
    let header = RadiusNativeGroupHeaderView(rasterizer: rasterizer)
    canvas.addSubview(header)
    let group = RadiusNativeTabGroup(id: "spacing", name: "Radius", tabIds: [1, 2], projectId: "owned-fixture")
    let child = RadiusNativeTabRowView(item: .init(id: "tab:2", kind: .tab, tabIds: [2], groupId: group.id,
      title: "New Chat", active: true, pinned: false, collapsed: false,
      frame: .init(x: 32, y: 84, width: 226, height: 34)))
    child.applyPresentation(item: child.item, tab: .init(tabId: 2, title: "New Chat", active: true),
      group: group, accentColor: .systemBlue, dark: false, metrics: .radiusDefaults,
      visualStyle: .radiusDefaults, motion: .radiusDefaults.respectingReducedMotion(true))
    canvas.addSubview(child)
    var commands: [RadiusNativeGroupCommand] = []
    header.onCommand = { commands.append($0) }
    for dark in [false, true] {
      for collapsed in [false, true] {
        header.apply(.init(group: group, collapsed: collapsed, preview: .init()), dark: dark,
          rowFocused: false, dragging: false, draggingFromThisGroup: false,
          reducedMotion: true, appearance: .radiusDefaults)
        for width: CGFloat in [180, 220, 248, 266, 360] {
          header.frame = .init(x: 8, y: 8, width: width - 10, height: 34)
          header.layoutSubtreeIfNeeded()
          header.mouseEntered(with: NSEvent())
          let controls = header.accessibleControls
          let disclosure = controls[1], action = controls[2]
          XCTAssertEqual(action.frame.maxX, header.bounds.maxX - 7)
          XCTAssertGreaterThanOrEqual(action.frame.minX - disclosure.frame.maxX, 2)
          let label = try XCTUnwrap(header.subviews.compactMap { $0 as? RadiusNativeTabLabel }.first)
          XCTAssertEqual(disclosure.frame.minX, label.frame.maxX)
          XCTAssertEqual(action.frame.midY + 2, disclosure.frame.midY)
          XCTAssertEqual(action.frame.size, CGSize(width: 22, height: 22))
          XCTAssertEqual(action.alphaValue, 1)
          let actionPoint = CGPoint(x: header.frame.minX + action.frame.midX,
            y: header.frame.minY + action.frame.midY)
          XCTAssertTrue(header.hitTest(actionPoint) === action)
          XCTAssertNil(header.hitTest(CGPoint(x: header.frame.maxX - 1, y: header.frame.midY)))
          XCTAssertEqual(action.accessibilityLabel(), "New tab in project group")
        }
      }
    }
    header.apply(.init(group: group, collapsed: false, preview: .init()), dark: false,
      rowFocused: false, dragging: false, draggingFromThisGroup: false,
      reducedMotion: true, appearance: .radiusDefaults)
    header.frame = .init(x: 8, y: 8, width: 256, height: 34)
    header.layoutSubtreeIfNeeded()
    header.mouseEntered(with: NSEvent())
    header.accessibleControls[2].performClick(nil)
    XCTAssertEqual(commands, [.newTabInGroup])
    child.mouseEntered(with: NSEvent())
    child.layoutSubtreeIfNeeded()
    XCTAssertFalse(window.isVisible)

    if let output = ProcessInfo.processInfo.environment["RADIUS_GROUP_SPACING_IMAGE"] {
      // Offscreen rendering of only these owned native views, not a screenshot
      // of the user's desktop. Optional visual evidence for this regression.
      let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 532, pixelsHigh: 268,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
      bitmap.size = canvas.bounds.size
      canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
      let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
      try png.write(to: URL(fileURLWithPath: output), options: .withoutOverwriting)
    }
  }
}
