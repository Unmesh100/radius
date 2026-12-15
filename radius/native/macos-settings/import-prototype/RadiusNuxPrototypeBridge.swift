import AppKit
import AudioToolbox
import CoreAudio
import Darwin

/// Passive lesson emphasis follows the actual nested tab's rounded outline.
/// Playback owns the opacity; no independent pulse or focus border is added.
@MainActor
private final class RadiusNuxGroupGlowView: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    init() {
        super.init(frame: .zero)
        wantsLayer = true
        isHidden = true
        setAccessibilityHidden(true)
    }
    required init?(coder: NSCoder) { nil }
    override func draw(_ dirtyRect: NSRect) {
        let corner = RadiusNativeTabMetrics.radiusDefaults.rowCornerRadius
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 4, dy: 4), xRadius: corner, yRadius: corner)
        // Feather the perimeter inside this view's drawing bounds. NSView's
        // backing-layer clipping can otherwise swallow a CALayer-only shadow.
        for radius in stride(from: 4, through: 1, by: -1) {
            let distance = Double(radius) / 2
            NSColor.systemBlue.withAlphaComponent(0.018 * exp(-distance * distance / 2)).setStroke()
            path.lineWidth = CGFloat(radius * 2)
            path.stroke()
        }
    }
    func update(frame: CGRect, amount: Double) {
        self.frame = frame.insetBy(dx: -4, dy: -4)
        alphaValue = max(0, min(1, amount))
        isHidden = alphaValue == 0
        needsDisplay = true
    }
}

/// The production compositor paints cached endpoint artwork over one live
/// material. Playback supplies the same normalized weights as a native swipe;
/// no second tint, per-frame bitmap, or independent animation is introduced.
@MainActor
private final class RadiusNuxChromeBackdropView: NSView {
    private let glass = RadiusNativeGlassEffectView(frame: .zero, placement: .overlay, cornerRadius: 14)
    let presentation = RadiusNativeSpaceBackdropPresentationView(frame: .zero)
    init() {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 14
        layer?.masksToBounds = true
        addSubview(glass); addSubview(presentation)
        setAccessibilityHidden(true)
    }
    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func layout() {
        super.layout()
        glass.frame = bounds; presentation.frame = bounds
    }
    func update(from: Int, to: Int, progress: Double, dark: Bool) {
        func endpoint(_ rgb: Int) -> RadiusNativeSpaceBackdropAppearance {
            .init(theme: .init(accentColor: .init(red: Double((rgb >> 16) & 255) / 255,
                green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)),
                look: nil, dark: dark)
        }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        glass.solidColor = dark ? NSColor(srgbRed: 30/255, green: 30/255, blue: 32/255, alpha: 1)
            : NSColor(srgbRed: 246/255, green: 246/255, blue: 248/255, alpha: 1)
        let reduceTransparency = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
        let increaseContrast = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        glass.applyEnvironment(reduceTransparency: reduceTransparency, increaseContrast: increaseContrast)
        glass.setTintColor(nil)
        // This passive window depicts the active browser without taking focus.
        presentation.updateEnvironment(active: true, reduceTransparency: reduceTransparency, increaseContrast: increaseContrast)
        presentation.samples = [.init(appearance: endpoint(from), weight: 1 - progress),
                                .init(appearance: endpoint(to), weight: progress)]
    }
}

// Host adapter only. The sidebar, navigation, tab/group surfaces, backdrop,
// blank-page artwork, and their metrics are the existing prototype/browser
// classes compiled by build-nux-preview.sh. No browser engine is started.
@MainActor
@objc(RadiusNuxPrototypeView)
public final class RadiusNuxPrototypeView: NSView {
    private let backdrop = RadiusImportWindowBackdropView()
    private let tutorialBackdrop = RadiusNuxChromeBackdropView()
    private let sidebar = RadiusImportSidebarView()
    private let blankPage = RadiusNativeBlankPageView(frame: .zero)
    private let lookView = RadiusNativeSpaceLookView(frame: .zero)
    private let picker = RadiusNativeOmniboxEditorView(frame: .zero)
    private var spaceLook: RadiusNativeSpaceLook?
    private var workspaceProvided = false
    private var workspaceSpaces: [PreviewWorkspaceSpace] = []
    private var workspaceSelectedID = ""
    private var pickerSignature = ""
    private var tutorialInput: NSDictionary?
    private var pickerRevision = 0
    private var tutorialFavicons: [String: String] = [:]
    private func tutorialToolIcon(_ terminal: Bool) -> String? {
        let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        let key = "tool/\(terminal)/\(dark)"
        if let cached = tutorialFavicons[key] { return cached }
        if !terminal {
            guard let url = Self.resourcesURL()?.appendingPathComponent("ChatFavicon-\(dark ? "dark" : "light").txt"),
                let uri = try? String(contentsOf: url, encoding: .utf8) else { return nil }
            tutorialFavicons[key] = uri
            return uri
        }
        guard let image = RadiusNativeOmniboxTerminalGlyph.image.copy() as? NSImage else { return nil }
        image.isTemplate = false
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 40, pixelsHigh: 40,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        rep.size = NSSize(width: 20, height: 20)
        NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: CGRect(x: 0, y: 0, width: 20, height: 20))
        (dark ? NSColor.white : NSColor.black).setFill()
        NSGraphicsContext.current?.compositingOperation = .sourceIn
        NSBezierPath(rect: CGRect(x: 0, y: 0, width: 20, height: 20)).fill()
        NSGraphicsContext.restoreGraphicsState()
        guard let data = rep.representation(using: .png, properties: [:]) else { return nil }
        let uri = "data:image/png;base64," + data.base64EncodedString()
        tutorialFavicons[key] = uri; return uri
    }
    private func tutorialFavicon(_ domain: String) -> String? {
        if let cached = tutorialFavicons[domain] { return cached }
        guard let url = Self.resourcesURL()?.appendingPathComponent("FixtureFavicons/\(domain).png"),
              let bytes = try? Data(contentsOf: url) else { return nil }
        let uri = "data:image/png;base64," + bytes.base64EncodedString()
        tutorialFavicons[domain] = uri
        return uri
    }
    private var showsTutorialPage: Bool { tutorialInput?["showPage"] as? Bool ?? true }
    private var researchSelected: Bool { tutorialInput?["research"] as? Bool == true }
    private var projectOpened: Bool { tutorialInput?["projectOpen"] as? Bool ?? (currentBeat >= 7) }
    private var currentBeat = 0
    private var colorRGB = 0x7DAFEF
    private var configured = false
    private var configuring = false
    private var fixtureContents: ImportedSpaceContents?
    private weak var adaptedSidebarDocument: NSView?
    private var splitRow: RadiusNuxPassiveSplitRow?
    private var retainedChatRow: RadiusNuxPassiveSplitRow?
    private var projectHeader: RadiusNativeGroupHeaderView?
    private weak var projectEmphasisTab: NSView?
    private let projectGlow = RadiusNuxGroupGlowView()
    private var sidebarBeat = -1
    private var splitHeaders: [RadiusNativeSplitTitleHeader] = []
    private var splitChrome: NSView?
    private var splitCardLayers: [RadiusNativeBrowserCardLayerGroup] = []
    private let splitFocus = CAShapeLayer()

    public override var isFlipped: Bool { true }
    public override var acceptsFirstResponder: Bool { false }
    @objc public var onSelectWorkspace: ((String) -> Void)? {
        didSet { setAccessibilityRole(onSelectWorkspace == nil ? .image : .group) }
    }
    private var workspaceButtons: [NSView] {
        workspaceProvided && onSelectWorkspace != nil ? sidebar.spaceButtons : []
    }
    public override func hitTest(_ point: NSPoint) -> NSView? {
        guard workspaceProvided, onSelectWorkspace != nil else { return nil }
        let local = convert(point, from: superview)
        guard bounds.contains(local) else { return nil }
        // Route the whole strip, not only painted dots: its native scroll view
        // must receive wheel events between targets without swiping Spaces.
        return sidebar.spacesView.hitTest(sidebar.convert(local, from: self))
    }
    public override func accessibilityChildren() -> [Any]? { workspaceButtons }

    // Coordinates are in this view's flipped coordinate system. The ObjC host
    // may put tutorial-only overlays here, never over Radius's real chrome.
    @objc public var contentFrame: NSRect {
        let sidebarWidth = min(bounds.width, RadiusNativeTabMetrics.radiusDefaults.sidebarWidth)
        return NSRect(x: sidebarWidth + 6, y: 6,
                      width: max(0, bounds.width - sidebarWidth - 12), height: max(0, bounds.height - 12))
    }
    @objc public var sidebarView: NSView { sidebar }
    @objc public private(set) var tutorialChromeTransitionProgress: Double = 1
    @objc public var tutorialChromeBlendWeights: [Double] { tutorialBackdrop.presentation.samples.map { Double($0.weight) } }
    @objc public var tutorialChromeRasterizationCount: Int { tutorialBackdrop.presentation.rasterizationCount }
    @objc(applyTutorialChromeProgress:)
    public func applyTutorialChromeProgress(_ progress: Double) {
        guard !workspaceProvided, spaceLook == nil else { return }
        let p = researchSelected ? max(0, min(1, progress)) : 0
        tutorialChromeTransitionProgress = p
        let eased = p * p * (3 - 2 * p)
        let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        tutorialBackdrop.update(from: colorRGB, to: 0x9D88CF, progress: eased, dark: dark)
    }
    @objc public var nativeBlankPageView: NSView { blankPage }
    @objc public var nativePickerView: NSView { picker }
    @objc public var tutorialPickerCardBounds: NSValue {
        NSValue(rect: RadiusNativeOmniboxPanelLayout.card(inPaintBounds: picker.bounds))
    }
    @objc public var nativeSplitRowView: NSView? { splitRow }
    @objc public var nativeRetainedChatRowView: NSView? { retainedChatRow }
    @objc public var nativeProjectHeaderView: NSView? { projectHeader }
    @objc public var nativeProjectGlowView: NSView { projectGlow }
    @objc public var nativeSidebarTitles: [String] {
        func labels(_ view: NSView) -> [String] {
            (view as? RadiusNativeTabLabel).map { [$0.stringValue] } ?? view.subviews.flatMap(labels)
        }
        return labels(sidebar)
    }
    @objc public var pickerSelectedIndex: Int { picker.debugSelectedIndex ?? -1 }
    @objc public var pickerIsActionsMode: Bool { !picker.isHidden && picker.debugActionsMode }
    @objc public var tutorialQuickActionTitles: [String] {
        RadiusNuxProductionPickerData.groupActions(prompt: "tutorial-picker", grouped: projectOpened).map(\.title)
    }
    @objc public var tutorialSpaceIcons: [String] { workspaceProvided ? [] : ["💻", "📣"] }
    // Production geometry, in the same flipped coordinates as contentFrame.
    // Empty outside split tutorial beats and for incoming metadata (never fixtures).
    @objc public var splitPaneFrames: [NSValue] { splitGeometry.panes.map { NSValue(rect: $0.frame) } }
    @objc public var splitDividerFrames: [NSValue] { splitGeometry.dividers.map { NSValue(rect: $0.frame) } }
    @objc public var splitContentFrames: [NSValue] {
        // Same no-bookmarks viewport calculation as
        // RadiusNativeSplitViewportGeometryEngine.layout; constants are
        // extracted from the production geometry file, not duplicated numbers.
        let chromeStackHeight = RadiusNativeBrowserGeometryEngine.toolbarVerticalInset * 2
            + RadiusNativeBrowserGeometryEngine.addressBarHeight + RadiusNativeBrowserGeometryEngine.toolbarBorderHeight
        return splitGeometry.panes.map { pane in
            let content = pane.frame.insetBy(dx: RadiusNativeSplitPaneChromeGeometry.cellBorderWidth,
                dy: RadiusNativeSplitPaneChromeGeometry.cellBorderWidth)
            return NSValue(rect: CGRect(x: content.minX, y: content.minY + chromeStackHeight,
                width: max(0, content.width), height: max(0, content.height - chromeStackHeight)))
        }
    }
    @objc public var nativeSplitHeaderViews: [NSView] { splitHeaders }
    private var isAgentSplit: Bool { currentBeat == 3 || currentBeat == 4 }
    private var isTerminalSplit: Bool { currentBeat == 10 || currentBeat == 11 }
    private var retainsChatSplit: Bool { !workspaceProvided && !researchSelected && projectOpened && (currentBeat == 9 || isTerminalSplit) }
    private var isTutorialSplit: Bool { !workspaceProvided && (currentBeat == 1 || isAgentSplit || isTerminalSplit) }
    private var focusedSplitTabID: Int { currentBeat == 11 ? 3 : isAgentSplit || isTerminalSplit ? 2 : 1 }
    // One passive presentation supplies both the pane headers and sidebar row.
    // No native tab state or chat surface binding is created by the tutorial.
    private var tutorialSplitSegments: [RadiusTabSegmentPresentation] {
        let source = sampleContents().previewItems
        return (0..<(currentBeat == 11 ? 3 : 2)).map { index in
            let favicon = isTerminalSplit ? nil : index == 0 ? source.first?.faviconData : isAgentSplit ? nil : source.dropFirst(3).first?.faviconData
            return RadiusTabSegmentPresentation(id: "tutorial/\(index)", tabId: index + 1,
                title: isTerminalSplit ? "Terminal" : index == 0 ? "Pull requests" : isAgentSplit ? "Chat" : "Docs",
                active: index + 1 == focusedSplitTabID, loading: false, audible: false, muted: false,
                favicons: favicon.map { ["data:image/png;base64," + $0.base64EncodedString()] }
                    ?? ((isTerminalSplit || isAgentSplit) ? tutorialToolIcon(isTerminalSplit).map { [$0] } ?? [] : []))
        }
    }
    private var splitGeometry: RadiusNativeSplitGeometryLayout {
        guard isTutorialSplit else { return .init(panes: [], dividers: []) }
        return RadiusNativeSplitPaneGeometryEngine.layoutWithDividers(browserCardFrame: contentFrame,
            splitLayout: .init(slots: [.init(id: "tutorial/split", root: .split(id: "tutorial/split", axis: .horizontal,
                children: [.leaf(id: "tutorial/left", tabId: 1), currentBeat == 11
                    ? .split(id: "tutorial/terminals", axis: .vertical,
                        children: [.leaf(id: "tutorial/right", tabId: 2), .leaf(id: "tutorial/below", tabId: 3)], sizes: [1, 1])
                    : .leaf(id: "tutorial/right", tabId: 2)], sizes: [1, 1]))],
                activeSlotId: "tutorial/split", focusedCellId: currentBeat == 11 ? "tutorial/below" : isAgentSplit || isTerminalSplit ? "tutorial/right" : "tutorial/left"),
            activeTabId: focusedSplitTabID)
    }
    @objc public var pickerIsPassive: Bool { picker.debugPassivePreview }
    @objc public var tutorialCaretFrame: NSValue { NSValue(rect: picker.debugPassiveCaretFrame) }
    @objc public var pickerHasInputMonitors: Bool { picker.debugHasInputMonitors }
    @objc public var pickerSuggestionCount: Int { picker.debugSuggestionCount }
    @objc public var usingIncomingWorkspace: Bool { workspaceProvided }
    @objc public var hasTutorialFixture: Bool { fixtureContents != nil }
    @objc public var workspaceName: String { activeWorkspace?.name ?? (workspaceProvided ? "" : researchSelected ? "GTM" : "Engineering") }
    @objc public var workspaceIcon: String? {
        switch activeWorkspace?.appearance.icon {
        case .emoji(let value): return value
        case .symbol(let value): return "symbol:" + value
        default: return nil
        }
    }
    @objc public var tutorialTabTitles: [String] { workspaceProvided ? [] : tutorialContents().openTabItems.map(\.title) }
    @objc public var tutorialPinDomains: [String] { workspaceProvided ? [] : tutorialContents().previewItems.map(\.domain) }
    @objc public var tutorialPickerValue: String { picker.passivePreviewValue ?? "" }
    @objc public var tutorialPickerSession: String { pickerSignature }
    @objc public var workspaceTabCount: Int {
        guard let active = activeWorkspace else { return workspaceProvided ? 0 : sampleContents().previewItems.count }
        return active.contents.previewItems.count + active.contents.openTabItems.count
    }
    @objc public var nativeLookView: NSView { lookView }
    @objc public var hasConfiguredLook: Bool { spaceLook != nil }
    @objc public var beat: Int { currentBeat }
    @objc public var accentHex: String { String(format: "#%06X", colorRGB) }
    // Read-only packaging diagnostics: verify a relocated image resolves its
    // own resources instead of silently relying on the development host bundle.
    @objc public var resourceDirectoryURL: URL? { Self.resourcesURL() }
    @objc public var fixtureFaviconCount: Int {
        let contents = workspaceProvided ? activeWorkspace?.contents ?? ImportedSpaceContents(previewItems: [], folderNames: [], openTabItems: []) : sampleContents()
        return (contents.previewItems + contents.openTabItems).filter { $0.faviconData != nil }.count
    }

    public override convenience init(frame: NSRect) { self.init(frame: frame, workspaceJSON: nil) }
    init(frame: NSRect, workspaceJSON: String?) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.cornerRadius = 14; layer?.masksToBounds = true
        identifier = NSUserInterfaceItemIdentifier("radius-nux-existing-prototype")
        setAccessibilityElement(true); setAccessibilityRole(.image)
        setAccessibilityLabel("Radius tutorial preview")
        setAccessibilityHelp("Local sample data in the existing Radius browser preview.")
        addSubview(backdrop); addSubview(tutorialBackdrop); addSubview(lookView); addSubview(sidebar); addSubview(blankPage); addSubview(picker)
        addSubview(projectGlow, positioned: .above, relativeTo: sidebar)
        picker.commandPalette = true; picker.isHidden = true
        // Establish real metadata before the first child configuration. An
        // invalid or empty supplied payload is never replaced by sample data.
        if let workspaceJSON { _ = applyWorkspaceJSON(workspaceJSON) }
        configure(beat: 0, hex: nil)
    }
    public required init?(coder: NSCoder) { nil }

    @objc(configureWithBeat:hex:)
    public func configure(beat: Int, hex: String?) {
        currentBeat = min(11, max(0, beat))
        if let hex {
            let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
            if digits.count == 6, digits.allSatisfy({ $0.isHexDigit }), let rgb = Int(digits, radix: 16) {
                colorRGB = rgb
            }
        }
        configured = true
        updateExistingViews()
    }

    @objc(configureTutorialInput:)
    public func configureTutorialInput(_ input: NSDictionary) {
        guard !workspaceProvided, tutorialInput != input else { return }
        let wasResearch = researchSelected
        let hadProject = projectOpened
        let showedPage = showsTutorialPage
        tutorialInput = input.copy() as? NSDictionary
        if wasResearch != researchSelected || hadProject != projectOpened || showedPage != showsTutorialPage { updateExistingViews() }
        else { updatePicker() }
        updateProjectEmphasis()
    }

    public override func layout() {
        super.layout()
        backdrop.frame = bounds
        tutorialBackdrop.frame = bounds
        lookView.frame = bounds
        sidebar.frame = NSRect(x: 0, y: 0,
            width: min(bounds.width, RadiusNativeTabMetrics.radiusDefaults.sidebarWidth), height: bounds.height)
        blankPage.frame = contentFrame
        blankPage.isHidden = isTutorialSplit
        sidebar.layoutSubtreeIfNeeded()
        adaptTutorialSidebar()
        updateProjectEmphasis()
        updateSplitHeaders()
        updatePicker()
    }

    private func updateProjectEmphasis() {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        guard !workspaceProvided, let surface = projectEmphasisTab, surface.window === window,
              surface.isDescendant(of: sidebar) else { projectGlow.isHidden = true; return }
        projectGlow.update(frame: surface.convert(surface.bounds, to: self),
            amount: tutorialInput?["projectEmphasis"] as? Double ?? 0)
    }

    private func updateSplitHeaders() {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        let panes = splitGeometry.panes
        if panes.isEmpty {
            splitChrome?.removeFromSuperview(); splitChrome = nil; splitCardLayers = []
        } else if splitChrome == nil || splitCardLayers.count != panes.count {
            splitChrome?.removeFromSuperview()
            let chrome = RadiusNuxSplitChromeView(frame: bounds); chrome.wantsLayer = true
            addSubview(chrome, positioned: .above, relativeTo: blankPage)
            splitChrome = chrome
            splitCardLayers = panes.map { _ in RadiusNativeBrowserCardLayerGroup() }
            if let layer = chrome.layer { splitCardLayers.forEach { $0.attach(to: layer) } }
            splitFocus.fillRule = .evenOdd; chrome.layer?.addSublayer(splitFocus)
        }
        splitChrome?.frame = bounds
        if splitHeaders.count != panes.count {
            splitHeaders.forEach { $0.removeFromSuperview() }
            splitHeaders = panes.map { _ in RadiusNativeSplitTitleHeader(frame: .zero) }
            splitHeaders.forEach {
                if picker.superview === self { addSubview($0, positioned: .below, relativeTo: picker) }
                else { addSubview($0, positioned: .above, relativeTo: splitChrome ?? blankPage) }
            }
        }
        let dark = spaceLook?.appearance == "dark" || (spaceLook?.appearance != "light" && effectiveAppearance.bestMatch(from: [.aqua,.darkAqua]) == .darkAqua)
        for (index, pane) in panes.enumerated() {
            let theme = RadiusNativeBrowserCardTheme(dark: dark, privateBrowsing: false)
            let inside = pane.frame.insetBy(dx: 1, dy: 1)
            let headerHeight = RadiusNativeBrowserGeometryEngine.addressBarHeight
                + RadiusNativeBrowserGeometryEngine.toolbarVerticalInset * 2 + RadiusNativeBrowserGeometryEngine.toolbarBorderHeight
            let paint = RadiusNativeBrowserCardChromePlan.card(key: pane.cellId, frame: pane.frame,
                radius: RadiusNativePageCorners.radius, theme: theme,
                header: CGRect(x: inside.minX, y: inside.minY, width: max(0, inside.width), height: min(max(0, inside.height), headerHeight)),
                hasSeparator: false, borderWidth: 1, focused: pane.focused)
            splitCardLayers[index].update(paint, bounds: bounds, scale: window?.backingScaleFactor ?? 2)
            if pane.focused {
                let color = NSColor.radiusHex(accentHex, fallback: .controlAccentColor)
                let accent = RadiusNativeRGBA(red: color.redComponent, green: color.greenComponent, blue: color.blueComponent, alpha: 0.54)
                splitFocus.frame = bounds
                splitFocus.path = RadiusNativeBrowserCardFocusRing(frame: pane.frame, accent: accent).path
                splitFocus.fillColor = accent.chromeCGColor
            }
            let header = splitHeaders[index]
            header.frame = RadiusNativeSplitPaneChromeGeometry.addressBarFrame(paneFrame: pane.frame)
            let segment = tutorialSplitSegments[index]
            header.update(tab: .init(tabId: pane.tabId, title: segment.title,
                url: "", active: pane.focused, favicons: segment.favicons),
                cellId: pane.cellId, dark: dark, splitEnabled: true, closeEnabled: true)
            // Callbacks remain nil. Root hitTest and AX image isolate all input.
            header.layoutSubtreeIfNeeded()
        }
    }
    public override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        if configured { updateExistingViews() }
    }

    private func updateExistingViews() {
        guard !configuring else { return }
        configuring = true
        defer { configuring = false }
        let dark = spaceLook?.appearance == "dark" || (spaceLook?.appearance != "light" && effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
        let active = activeWorkspace
        let identity = active?.appearance ?? ImportedSpaceAppearance(colorRGB: workspaceProvided ? nil : researchSelected ? 0x9D88CF : colorRGB, icon: workspaceProvided ? nil : .emoji(researchSelected ? "📣" : "💻"))
        let research = ImportedSpaceAppearance(colorRGB: 0x9D88CF, icon: .emoji("📣"))
        let contents = workspaceProvided ? active?.contents ?? ImportedSpaceContents(previewItems: [], folderNames: [], openTabItems: []) : tutorialContents()
        // The original model supplies the tabs and favicon bytes. Only tutorial
        // names are adapted; no database, network, or installed browser is read.
        sidebar.configure(name: workspaceName, appearance: identity, contents: contents,
            openTabs: true, dark: dark,
            spaces: workspaceProvided ? workspaceSpaces.filter(\.selected).map { ImportPreviewSpaceIdentity(id: $0.id, name: $0.name, appearance: $0.appearance) } : [ImportPreviewSpaceIdentity(id: "tutorial/work", name: "Engineering", appearance: .init(colorRGB: colorRGB, icon: .emoji("💻"))),
                     ImportPreviewSpaceIdentity(id: "tutorial/research", name: "GTM", appearance: research)],
            selectedSpaceID: workspaceProvided ? active?.id ?? "" : researchSelected ? "tutorial/research" : "tutorial/work",
            groupedOpenTabs: !workspaceProvided && projectOpened,
            maximumOpenTabs: workspaceProvided ? 2 : 3,
            selectedOpenTabIndex: 0,
            onSelectSpace: { [weak self] id in
                guard let self else { return }
                let restoreFocus = self.workspaceButtons.contains { self.window?.firstResponder === $0 }
                self.onSelectWorkspace?(id)
                if restoreFocus, let button = self.sidebar.spaceButtons.first(where: { $0.space?.id == id }) {
                    self.window?.makeFirstResponder(button)
                }
            })
        if sidebarBeat != currentBeat {
            sidebarBeat = currentBeat
            sidebar.needsLayout = true
        }
        backdrop.update(colorRGB: spaceLook != nil ? colorRGB : workspaceProvided ? active?.appearance.colorRGB : researchSelected ? 0x9D88CF : colorRGB, dark: dark)
        let usesTutorialBackdrop = !workspaceProvided && spaceLook == nil
        backdrop.isHidden = usesTutorialBackdrop
        tutorialBackdrop.isHidden = !usesTutorialBackdrop
        if usesTutorialBackdrop { applyTutorialChromeProgress(tutorialChromeTransitionProgress) }
        lookView.look = spaceLook; lookView.dark = dark
        lookView.reduceTransparency = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
        lookView.increaseContrast = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        blankPage.update(dark: dark, emptyWindow: false)
        let descriptions = ["Pins and spaces", "Split view", "Search your tabs", "Agent request", "Agent result", "Add a project", "Choose a project folder", "Project opened", "Choose a terminal", "Terminal opened", "Terminal to the right", "Terminal below"]
        setAccessibilityValue(workspaceProvided ? "Import preview: " + workspaceName : descriptions[currentBeat] + ". Local sample content.")
        needsLayout = true; layoutSubtreeIfNeeded()
    }

    private func tutorialContents() -> ImportedSpaceContents {
        let source = sampleContents()
        if researchSelected {
            // Separate workstream, not a renamed engineering tab. Reuse only
            // packaged favicons; the tutorial never reads live browser data.
            func tab(_ title: String, _ domain: String) -> ImportedTabPreview {
                let icon = Self.resourcesURL()?.appendingPathComponent("FixtureFavicons/\(domain).png")
                return .init(title: title, domain: domain, faviconData: icon.flatMap { try? Data(contentsOf: $0) })
            }
            return .init(previewItems: [tab("Notion", "notion.so"), tab("Calendar", "calendar.google.com"),
                                       tab("Gmail", "mail.google.com")],
                         folderNames: [], openTabItems: [tab("GTM launch plan", "notion.so"),
                           tab("Campaign calendar", "calendar.google.com"), tab("Launch messaging", "docs.google.com")])
        }
        // Curate the displayed pins separately from the source favicon catalog:
        // legacy split previews still resolve Docs from that catalog. Every
        // Engineering beat uses this exact set, with no GTM or placeholder pins.
        let engineeringPins = ["github.com", "figma.com"].compactMap { domain in
            source.previewItems.first { $0.domain == domain }
        }
        if isTutorialSplit {
            return .init(previewItems: engineeringPins, folderNames: source.folderNames, openTabItems: [])
        }
        if currentBeat == 9 && projectOpened {
            return .init(previewItems: engineeringPins, folderNames: [], openTabItems: [
                .init(title: "Terminal", domain: "radius", faviconData: nil)])
        }
        if currentBeat >= 5 && !projectOpened {
            var tabs = [ImportedTabPreview(title: "New Tab", domain: "radius://newtab", faviconData: nil)]
            if currentBeat == 9 { tabs.append(.init(title: "Terminal", domain: "radius", faviconData: nil)) }
            return .init(previewItems: engineeringPins, folderNames: [], openTabItems: tabs)
        }
        return .init(previewItems: engineeringPins, folderNames: source.folderNames,
            openTabItems: showsTutorialPage ? [.init(title: "Pull requests", domain: "github.com", faviconData: source.previewItems.first?.faviconData)] : [])
    }

    private func adaptTutorialSidebar() {
        guard !workspaceProvided else { splitRow = nil; retainedChatRow = nil; projectHeader = nil; projectEmphasisTab = nil; return }
        guard let scroll = sidebar.subviews.compactMap({ $0 as? NSScrollView }).first,
              let document = scroll.documentView, document !== adaptedSidebarDocument else { return }
        adaptedSidebarDocument = document
        splitRow = nil; retainedChatRow = nil; projectHeader = nil; projectEmphasisTab = nil
        let metrics = RadiusNativeTabMetrics.radiusDefaults
        let dark = spaceLook?.appearance == "dark" || (spaceLook?.appearance != "light" && effectiveAppearance.bestMatch(from: [.aqua,.darkAqua]) == .darkAqua)
        if isTutorialSplit {
            let row = RadiusNuxPassiveSplitRow(segments: tutorialSplitSegments, dark: dark)
            // Split tabs belong to the same project as standalone tabs. Keep
            // their outer row inset while preserving native split geometry.
            let leftInset = projectOpened ? metrics.groupedLeftInset : metrics.normalLeftInset
            let rightInset = projectOpened ? metrics.groupedRightInset : metrics.normalRightInset
            row.frame = CGRect(x: leftInset,
                y: (document.subviews.map { $0.frame.maxY }.max() ?? 0) + metrics.rowSpacing,
                width: document.bounds.width - leftInset - rightInset, height: metrics.rowHeight)
            document.addSubview(row); row.layoutSubtreeIfNeeded(); splitRow = row
            document.setFrameSize(NSSize(width: document.frame.width, height: max(scroll.bounds.height, row.frame.maxY + 8)))
        }
        if retainsChatSplit {
            // Opening a terminal adds a collection after the existing page/chat
            // split. Multiplex grows only that terminal collection; it never
            // unpacks or replaces the earlier split in the project sidebar.
            let tabRows = document.subviews.filter {
                $0.accessibilityIdentifier().hasPrefix("import-preview.tab.open/") || $0 === splitRow
            }
            if let top = tabRows.map({ $0.frame.minY }).min() {
                for view in document.subviews where view.frame.minY >= top {
                    view.frame.origin.y += metrics.rowHeight + metrics.rowSpacing
                }
                let segments = ["Pull requests", "Chat"].enumerated().map { index, title in
                    RadiusTabSegmentPresentation(id: "tutorial/\(index)", tabId: index + 1,
                        title: title, active: false, loading: false, audible: false, muted: false,
                        favicons: index == 0 ? tutorialFavicon("github.com").map { [$0] } ?? [] : tutorialToolIcon(false).map { [$0] } ?? [])
                }
                let row = RadiusNuxPassiveSplitRow(segments: segments, dark: dark, selected: false)
                row.frame = CGRect(x: metrics.groupedLeftInset, y: top,
                    width: document.bounds.width - metrics.groupedLeftInset - metrics.groupedRightInset,
                    height: metrics.rowHeight)
                document.addSubview(row); row.layoutSubtreeIfNeeded(); retainedChatRow = row
            }
        }
        guard
              let oldProjects = document.subviews.first(where: { $0.accessibilityLabel() == "Projects (preview)" }) else { return }
        let oldFrame = oldProjects.frame
        for view in document.subviews where view.frame.intersects(oldFrame) { view.removeFromSuperview() }
        let section = RadiusNativeProjectsHeaderView(frame: CGRect(x: 0, y: oldFrame.minY,
            width: document.bounds.width, height: metrics.projectsHeaderHeight))
        section.dark = dark; section.collapsed = false; section.alwaysShowsDisclosure = true
        document.addSubview(section)
        section.layoutSubtreeIfNeeded()
        if !projectOpened {
            // Keep the native Add a project empty state visible from the first
            // lesson, then replace it with the real group after folder selection.
            let height = CGFloat(metrics.projectsEmptyRowHeight)
            let offset = height + CGFloat(metrics.rowSpacing)
            let top = section.frame.maxY
            for view in document.subviews where view !== section && view.frame.minY >= top {
                view.frame.origin.y += offset
            }
            let add = RadiusNativeAddProjectButton(frame: CGRect(
                x: metrics.normalLeftInset, y: top,
                width: max(0, document.bounds.width - metrics.normalLeftInset - metrics.normalRightInset), height: height))
            add.target = nil; add.action = nil
            add.update(dark: dark, surface: .placeholder)
            document.addSubview(add); add.layoutSubtreeIfNeeded()
            document.setFrameSize(NSSize(width: document.frame.width,
                height: max(scroll.bounds.height, (document.subviews.map { $0.frame.maxY }.max() ?? 0) + 8)))
        }
        guard projectOpened else { return }

        // Move the prototype's real normal-tab surfaces into a project group.
        // Only the tutorial document view is touched, never a browser tab model.
        let tabControls = document.subviews.filter { $0.accessibilityIdentifier().hasPrefix("import-preview.tab.open/") || $0 === splitRow || $0 === retainedChatRow }
        guard let firstY = tabControls.map({ $0.frame.minY }).min(),
              let lastY = tabControls.map({ $0.frame.maxY }).max() else { return }
        let rows = document.subviews.filter { $0.frame.minY >= firstY && $0.frame.maxY <= lastY }
        let headerY = section.frame.maxY
        let rowY = headerY + metrics.groupHeaderHeight + metrics.rowSpacing
        let extraHeight = metrics.groupHeaderHeight + metrics.rowSpacing + lastY - firstY + metrics.groupBackgroundBottomPadding
        for view in document.subviews where !rows.contains(view) && view !== section && view.frame.minY >= headerY {
            view.frame.origin.y += extraHeight
        }
        for view in rows { view.frame.origin.y += rowY - firstY }
        let surface = RadiusNativeGroupSurfaceView(frame: CGRect(x: metrics.normalLeftInset, y: headerY,
            width: document.bounds.width - metrics.normalLeftInset - metrics.groupHeaderRightInset, height: extraHeight))
        surface.configure(dark: dark, appearance: RadiusNativeTabAppearance.radiusDefaults, cornerRadius: metrics.rowCornerRadius)
        document.addSubview(surface, positioned: .below, relativeTo: nil)
        projectEmphasisTab = tabControls.min { $0.frame.minY < $1.frame.minY }
        let header = RadiusNativeGroupHeaderView(rasterizer: .init())
        header.frame = CGRect(x: surface.frame.minX, y: headerY, width: surface.frame.width, height: metrics.groupHeaderHeight)
        header.apply(.init(group: .init(id: "tutorial/radius", name: "radius", tabIds: [1],
            projectId: "tutorial/radius", workspaceKind: "project"), collapsed: false, preview: .init()),
            dark: dark, rowFocused: false, dragging: false, draggingFromThisGroup: false, reducedMotion: true,
            appearance: .radiusDefaults, metrics: metrics)
        document.addSubview(header); header.layoutSubtreeIfNeeded(); projectHeader = header
        if currentBeat == 9, let terminal = tabControls.compactMap({ $0 as? RadiusImportPreviewControl }).last {
            for view in rows {
                if let surface = view as? RadiusNativeTabSelectionSurface { surface.frame = terminal.frame }
                if let label = view as? RadiusNativeTabLabel {
                    label.textColor = (label.frame.minY == terminal.frame.minY
                        ? RadiusNativeTabAppearance.radiusDefaults.activeText(dark: dark)
                        : RadiusNativeTabAppearance.radiusDefaults.inactiveText(dark: dark)).nsColor
                }
            }
            tabControls.forEach { $0.setAccessibilityValue($0 === terminal ? "Selected" : "Not selected") }
            let image = RadiusNativeOmniboxTerminalGlyph.image.copy() as! NSImage
            image.isTemplate = false
            image.lockFocus()
            RadiusNativeTabAppearance.radiusDefaults.activeText(dark: dark).nsColor.setFill()
            NSGraphicsContext.current?.compositingOperation = .sourceAtop
            NSBezierPath(rect: CGRect(origin: .zero, size: image.size)).fill()
            image.unlockFocus()
            terminal.paint = { rect, _ in
                let geometry = RadiusTabChromeLayoutEngine.layout(bounds: rect, variant: .grouped)
                image.draw(in: geometry.iconFrame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            }
            for label in sidebar.subviews.compactMap({ $0 as? RadiusNativeTabLabel }) where label.stringValue == "radius://newtab" {
                label.stringValue = "Terminal · radius"
            }
        }
        document.setFrameSize(NSSize(width: document.frame.width,
            height: max(scroll.bounds.height, (document.subviews.map { $0.frame.maxY }.max() ?? 0) + 8)))
    }

    private struct PreviewWorkspaceSpace {
        let id: String
        let name: String
        let selected: Bool
        let appearance: ImportedSpaceAppearance
        let contents: ImportedSpaceContents
    }
    private var activeWorkspace: PreviewWorkspaceSpace? {
        workspaceSpaces.first(where: { $0.id == workspaceSelectedID }) ?? workspaceSpaces.first(where: \.selected) ?? workspaceSpaces.first
    }
    @discardableResult
    private func applyWorkspaceJSON(_ json: String) -> Bool {
        workspaceProvided = true; workspaceSpaces = []; workspaceSelectedID = ""; fixtureContents = nil
        guard json.utf8.count <= 2 * 1024 * 1024, let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let spaces = object["spaces"] as? [[String: Any]], spaces.count <= RadiusNativeSpace.maximumCount else { return false }
        workspaceSelectedID = String((object["selectedSpaceID"] as? String ?? "").prefix(512))
        var ids = Set<String>()
        for space in spaces {
            guard let id = space["id"] as? String, !id.isEmpty, id.count <= 512, ids.insert(id).inserted else { continue }
            let name = String((space["name"] as? String ?? "").prefix(512))
            let hex = space["colorHex"] as? String ?? ""
            let rgb = hex.range(of: "^#[a-fA-F0-9]{6}$", options: .regularExpression) == nil ? nil : Int(hex.dropFirst(), radix: 16)
            let icon = (space["icon"] as? String).flatMap { value -> ImportedSpaceIcon? in
                guard !value.isEmpty, value.utf16.count <= 64,
                      !value.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else { return nil }
                // Radius persists SF Symbols with a prefix; older Arc preview
                // metadata also supplies bare symbol names. Never render an
                // unavailable symbol's name (e.g. "planet") as an emoji.
                let symbol = value.hasPrefix("symbol:") ? String(value.dropFirst(7)) : value
                if NSImage(systemSymbolName: symbol, accessibilityDescription: nil) != nil { return .symbol(symbol) }
                // Match the app's single-grapheme Space icon contract, including
                // composed emoji. Unsupported names use the normal colored dot.
                return !value.hasPrefix("symbol:") && value.count == 1 ? .emoji(value) : nil
            }
            var pins: [ImportedTabPreview] = [], tabs: [ImportedTabPreview] = []
            for item in (space["previewItems"] as? [[String: Any]] ?? []).prefix(100) {
                let url = item["url"] as? String ?? ""
                let domain = String((item["domain"] as? String ?? URLComponents(string: url)?.host ?? "").prefix(512))
                let title = String((item["title"] as? String ?? domain).prefix(512))
                guard !title.isEmpty || !domain.isEmpty else { continue }
                var favicon: Data?
                if let uri = item["faviconDataUrl"] as? String, uri.utf8.count <= 128 * 1024,
                   uri.lowercased().hasPrefix("data:image/"), let comma = uri.firstIndex(of: ","),
                   uri[..<comma].lowercased().hasSuffix(";base64"),
                   let bytes = Data(base64Encoded: String(uri[uri.index(after: comma)...])), bytes.count <= 96 * 1024 {
                    favicon = bytes
                }
                let tab = ImportedTabPreview(title: title, domain: domain, faviconData: favicon)
                if item["pinned"] as? Bool == true { pins.append(tab) } else { tabs.append(tab) }
            }
            let folders = (space["folderNames"] as? [String] ?? []).prefix(32).map { String($0.prefix(512)) }
            workspaceSpaces.append(.init(id: id, name: name, selected: space["selected"] as? Bool == true, appearance: .init(colorRGB: rgb, icon: icon),
                contents: .init(previewItems: pins, folderNames: folders, openTabItems: tabs)))
        }
        return true
    }
    @objc(configureWorkspaceJSON:)
    @discardableResult public func configureWorkspaceJSON(_ json: String) -> Bool {
        let valid = applyWorkspaceJSON(json)
        // The live SpacePageHost keeps footer chrome stationary and updates
        // only indicator selection. A push on this ancestor moves the retained
        // dots and plus even though their own frames/scroll offset never change.
        // Refresh the preview content in place; the shared Space buttons own
        // their normal selection feedback (including Reduced Motion).
        sidebar.layer?.removeAnimation(forKey: "transition")
        updateExistingViews(); return valid
    }
    @objc(configureLookJSON:)
    @discardableResult public func configureLookJSON(_ json: String?) -> Bool {
        guard let json else { spaceLook = nil; updateExistingViews(); return true }
        guard json.utf8.count < 16384, let data = json.data(using: .utf8),
              let look = try? JSONDecoder().decode(RadiusNativeSpaceLook.self, from: data), look.valid else { return false }
        spaceLook = look
        if let first = look.colors.first, let rgb = Int(first.hex.dropFirst(), radix: 16) { colorRGB = rgb }
        updateExistingViews(); return true
    }
    private func updatePicker() {
        let mode = tutorialInput?["picker"] as? String ?? (currentBeat == 8 ? "terminal" : currentBeat == 2 ? "tabs" : "")
        let query = tutorialInput?["query"] as? String ?? ""
        let selected = tutorialInput?["selection"] as? Int ?? 0
        let visible = !workspaceProvided && !mode.isEmpty
        guard visible else { if picker.isSessionActive { picker.dismissActiveSession() }; picker.isHidden = true; pickerSignature = ""; return }
        let dark = spaceLook?.appearance == "dark" || (spaceLook?.appearance != "light" && effectiveAppearance.bestMatch(from: [.aqua,.darkAqua]) == .darkAqua)
        let actionsMode = mode == "actions"
        // Query edits and project filtering retain one mounted native editor.
        let signature = "\(actionsMode)/\(mode == "terminal")/\(dark)/\(accentHex)/\(bounds.width)/\(bounds.height)"
        // Production centers its palette in rootView.bounds, not the web pane.
        var anchor = RadiusNativeSidebarBrowserGeometry.searchAnchor(in: bounds)
        // Every tutorial ⌘L surface has the same compact width, regardless of
        // its results or the number of browser panes behind it.
        anchor.size.width = min(520, anchor.width)
        anchor.origin.x = bounds.midX - anchor.width / 2
        if mode == "terminal" {
            // Leave room beneath the card for the instructional keycaps.
            let cueRoom: CGFloat = 90
            anchor.origin.y = min(anchor.minY, max(bounds.minY + 16, bounds.maxY - 312 - cueRoom))
            anchor.size.height = min(anchor.height, max(96, bounds.maxY - anchor.minY - cueRoom))
        }
        let groupActions = RadiusNuxProductionPickerData.groupActions(prompt: "tutorial-picker", grouped: projectOpened)
        let actions = RadiusNuxProductionPickerData.commandActions(prompt: "tutorial-picker")
        let request = RadiusNativeOmniboxShowRequest(promptId: "tutorial-picker-\(mode)", anchorRect: .init(anchor), initialValue: "", selectInitialText: false,
            placeholder: "Search or enter URL", accentColor: accentHex, appearance: dark ? "dark" : "light",
            defaultActions: groupActions,
            actions: actions, actionsTabEnabled: true, initialActionsMode: actionsMode)
        if signature != pickerSignature {
            pickerSignature = signature; pickerRevision = 0
            _ = picker.show(request: request, onInput: { _ in }, onResolve: { _ in }, passivePreview: true)
        }
        _ = picker.setPassivePreviewValue(query)
        pickerRevision += 1
        if mode == "terminal" {
            // The project-aware suggestion opens a sibling in this project.
            // Actions' terminal.new is standalone and would lose that context.
            let index = min(groupActions.count - 1, max(0, selected))
            _ = picker.update(.init(suggestions: groupActions, selection: .init(line: index, matchId: groupActions[index].id), resultSeq: pickerRevision, sessionId: "tutorial"))
        } else if actionsMode {
            // Native Actions owns filtering/selection; provider suggestions
            // are intentionally ignored while this scope is active.
            _ = picker.update(.init(suggestions: [], actions: actions))
        }
        if mode == "search" {
            var searchURL = URLComponents()
            searchURL.scheme = "https"
            searchURL.host = "www.google.com"
            searchURL.path = "/search"
            searchURL.queryItems = [URLQueryItem(name: "q", value: query)]
            let suggestions: [RadiusNativeOmniboxSuggestion] = [
                .init(id: "demo-search", title: query.isEmpty ? "Search the web" : query,
                      subtitle: "Search the web", url: searchURL.string ?? "", type: "search"),
                .init(id: "demo-repository", title: "Radius browser · GitHub", subtitle: "github.com/radius/browser",
                      url: "https://github.com/radius/browser/pulls", type: "history-url", faviconDataUri: tutorialFavicon("github.com"))]
            _ = picker.update(.init(suggestions: suggestions, selection: .init(line: 1, matchId: "demo-repository"), resultSeq: pickerRevision, sessionId: "tutorial"))
        } else if mode == "tabs" || mode == "docs" {
            let docsOnly = mode == "docs"
            var suggestions: [RadiusNativeOmniboxSuggestion] = [
                .init(id: docsOnly ? "demo-docs" : "demo-guide", title: "Docs", subtitle: "Google Docs",
                      url: "https://docs.google.com", type: "history-url", faviconDataUri: tutorialFavicon("docs.google.com"))]
            if !docsOnly && showsTutorialPage {
                suggestions.append(.init(id: "demo-tab", title: "Pull requests", subtitle: "Switch to open tab",
                    url: "https://github.com/radius/browser/pulls", type: "open-tab", faviconDataUri: tutorialFavicon("github.com")))
            }
            let index = min(suggestions.count - 1, max(0, selected))
            _ = picker.update(.init(suggestions: suggestions, selection: .init(line: index,
                matchId: suggestions[index].id), resultSeq: pickerRevision, sessionId:"tutorial"))
        }
        // Paint the real modifier affordance without posting keyboard events
        // or resolving this passive palette's selected command.
        picker.debugSetCommandHeld(tutorialInput?["commandHeld"] as? Bool ?? false)
        picker.setPassiveCaretVisible(tutorialInput?["caretVisible"] as? Bool ?? true)
    }

    private func sampleContents() -> ImportedSpaceContents {
        if let fixtureContents { return fixtureContents }
        let source = StubImportBackend().discover(.arc)
            .first(where: { $0.name == "Work" })?.spaces.first?.contents
            ?? ImportedSpaceContents(previewItems: [], folderNames: [], openTabItems: [])
        let resources = Self.resourcesURL()
        func localFavicon(_ tab: ImportedTabPreview) -> ImportedTabPreview {
            var result = tab
            if result.faviconData == nil, let resources {
                result.faviconData = try? Data(contentsOf: resources
                    .appendingPathComponent("FixtureFavicons", isDirectory: true)
                    .appendingPathComponent(tab.domain + ".png"))
            }
            return result
        }
        let result = ImportedSpaceContents(previewItems: source.previewItems.map(localFavicon),
            folderNames: [], openTabItems: source.openTabItems.map(localFavicon))
        fixtureContents = result
        return result
    }

    static func resourcesURL() -> URL? {
        // Bundle.main is the Electron/test host, not this dylib. Resolve the
        // sibling resource bundle from our loaded image, so relocation works.
        var info = Dl_info()
        guard dladdr(#dsohandle, &info) != 0, let path = info.dli_fname else { return nil }
        return URL(fileURLWithPath: String(cString: path)).deletingLastPathComponent()
            .appendingPathComponent("RadiusNuxPreviewResources.bundle/Contents/Resources", isDirectory: true)
    }
}

@MainActor
private final class RadiusNuxSplitChromeView: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

// Host-only composition of the actual production split-segment views. Segment
// typography, favicon/status/close controls and internal layout are unchanged
// source; the outer layout/surface uses the same contracts as TabRowView.layout.
// No controller, tab store, intent handler, or interaction callback is attached.
@MainActor
private final class RadiusNuxPassiveSplitRow: NSView {
    private let surface = RadiusNativeTabSelectionSurface()
    private let segments: [RadiusNativeSplitSegmentView]
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    init(segments: [RadiusTabSegmentPresentation], dark: Bool, selected: Bool = true) {
        self.segments = segments.map { RadiusNativeSplitSegmentView(segment: $0) }
        super.init(frame: .zero)
        addSubview(surface)
        surface.configure(selected: selected, dark: dark, cornerRadius: RadiusNativeTabMetrics.radiusDefaults.rowCornerRadius,
            appearance: .radiusDefaults, style: .selectedTab)
        for (index, view) in self.segments.enumerated() {
            view.segmentIndex = index
            view.applyPresentation(segment: segments[index], dark: dark, rowHovered: false,
                reducedMotion: true, visualStyle: .radiusDefaults)
            addSubview(view)
        }
        setAccessibilityElement(false)
    }
    required init?(coder: NSCoder) { nil }
    override func layout() {
        super.layout()
        let geometry = RadiusTabChromeLayoutEngine.layout(bounds: bounds,
            variant: .split(segmentStatusVisible: segments.map { $0.segment.audible || $0.segment.muted }))
        surface.frame = geometry.surfaceFrame
        for (index, segment) in segments.enumerated() where geometry.splitSegments.indices.contains(index) {
            segment.frame = geometry.splitSegments[index].frame
        }
    }
}

// All entry points must be called on the AppKit main thread. Create returns a
// +1 NSView pointer: adopt with CFBridgingRelease/__bridge_transfer, OR pair it
// with Release. Update borrows the pointer. Keep the dylib loaded while views live.
@MainActor
@_cdecl("RadiusNuxPrototypeCreate")
public func RadiusNuxPrototypeCreate(_ width: Double, _ height: Double) -> UnsafeMutableRawPointer? {
    guard Thread.isMainThread, width.isFinite, height.isFinite, width >= 0, height >= 0 else { return nil }
    return Unmanaged.passRetained(RadiusNuxPrototypeView(frame: NSRect(x: 0, y: 0, width: width, height: height))).toOpaque()
}

@MainActor
@_cdecl("RadiusNuxPrototypeUpdate")
public func RadiusNuxPrototypeUpdate(_ pointer: UnsafeMutableRawPointer?, _ beat: Int32, _ hex: UnsafePointer<CChar>?) {
    guard Thread.isMainThread, let pointer else { return }
    let view = Unmanaged<RadiusNuxPrototypeView>.fromOpaque(pointer).takeUnretainedValue()
    view.configure(beat: Int(beat), hex: hex.map { String(cString: $0) })
}

// A distinct creation path prevents even the first configuration from showing
// tutorial records in an import review. Invalid input produces an empty preview.
@MainActor
@_cdecl("RadiusNuxPrototypeCreateWithWorkspaceJSON")
public func RadiusNuxPrototypeCreateWithWorkspaceJSON(_ width: Double, _ height: Double, _ json: UnsafePointer<CChar>?) -> UnsafeMutableRawPointer? {
    guard Thread.isMainThread, width.isFinite, height.isFinite, width >= 0, height >= 0 else { return nil }
    let text = boundedPreviewString(json, limit: 2 * 1024 * 1024) ?? "{}"
    return Unmanaged.passRetained(RadiusNuxPrototypeView(frame: NSRect(x: 0, y: 0, width: width, height: height), workspaceJSON: text)).toOpaque()
}

@MainActor
@_cdecl("RadiusNuxPrototypeUpdateWorkspaceJSON")
public func RadiusNuxPrototypeUpdateWorkspaceJSON(_ pointer: UnsafeMutableRawPointer?, _ json: UnsafePointer<CChar>?) {
    guard Thread.isMainThread, let pointer else { return }
    let view = Unmanaged<RadiusNuxPrototypeView>.fromOpaque(pointer).takeUnretainedValue()
    _ = view.configureWorkspaceJSON(boundedPreviewString(json, limit: 2 * 1024 * 1024) ?? "{}")
}

@MainActor
@_cdecl("RadiusNuxPrototypeConfigureLook")
public func RadiusNuxPrototypeConfigureLook(_ pointer: UnsafeMutableRawPointer?, _ json: UnsafePointer<CChar>?) -> Int32 {
    guard Thread.isMainThread, let pointer else { return 0 }
    let view = Unmanaged<RadiusNuxPrototypeView>.fromOpaque(pointer).takeUnretainedValue()
    if json == nil { return view.configureLookJSON(nil) ? 1 : 0 }
    guard let text = boundedPreviewString(json, limit: 16384) else { return 0 }
    return view.configureLookJSON(text) ? 1 : 0
}

private func boundedPreviewString(_ value: UnsafePointer<CChar>?, limit: Int) -> String? {
    guard let value else { return nil }
    let length = strnlen(value, limit + 1)
    guard length <= limit else { return nil }
    return String(bytes: UnsafeRawBufferPointer(start: value, count: length), encoding: .utf8)
}

@MainActor
@_cdecl("RadiusNuxPrototypeGetContentFrame")
public func RadiusNuxPrototypeGetContentFrame(_ pointer: UnsafeMutableRawPointer?,
    _ x: UnsafeMutablePointer<Double>?, _ y: UnsafeMutablePointer<Double>?,
    _ width: UnsafeMutablePointer<Double>?, _ height: UnsafeMutablePointer<Double>?) {
    guard Thread.isMainThread, let pointer else { return }
    let rect = Unmanaged<RadiusNuxPrototypeView>.fromOpaque(pointer).takeUnretainedValue().contentFrame
    x?.pointee = rect.minX; y?.pointee = rect.minY; width?.pointee = rect.width; height?.pointee = rect.height
}

@MainActor
@_cdecl("RadiusNuxPrototypeRelease")
public func RadiusNuxPrototypeRelease(_ pointer: UnsafeMutableRawPointer?) {
    guard Thread.isMainThread, let pointer else { return }
    Unmanaged<RadiusNuxPrototypeView>.fromOpaque(pointer).release()
}

private func readAudioProperty<T>(
    _ object: AudioObjectID, _ selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope, element: AudioObjectPropertyElement = kAudioObjectPropertyElementMain,
    into value: inout T
) -> Bool {
    var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: element)
    var size = UInt32(MemoryLayout<T>.size)
    return withUnsafeMutablePointer(to: &value) {
        AudioObjectGetPropertyData(object, &address, 0, nil, &size, $0) == noErr
    }
}

// Read the output macOS directs app audio to. Return unknown for fixed-volume
// outputs (such as HDMI) with no readable volume control.
@_cdecl("RadiusNuxPrototypeGetOutputVolume")
public func RadiusNuxPrototypeGetOutputVolume(_ scalar: UnsafeMutablePointer<Float32>) -> UInt32 {
    var device = AudioDeviceID(kAudioObjectUnknown)
    guard readAudioProperty(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice,
                            scope: kAudioObjectPropertyScopeGlobal, into: &device),
          device != kAudioObjectUnknown else { return kAudioObjectUnknown }

    let output = kAudioDevicePropertyScopeOutput
    var level: Float32 = 0
    if !readAudioProperty(device, kAudioHardwareServiceDeviceProperty_VirtualMainVolume, scope: output, into: &level),
       !readAudioProperty(device, kAudioDevicePropertyVolumeScalar, scope: output, into: &level) {
        var left: Float32 = 0
        var right: Float32 = 0
        let hasLeft = readAudioProperty(device, kAudioDevicePropertyVolumeScalar, scope: output, element: 1, into: &left)
        let hasRight = readAudioProperty(device, kAudioDevicePropertyVolumeScalar, scope: output, element: 2, into: &right)
        guard hasLeft || hasRight else { return kAudioObjectUnknown }
        level = hasLeft && hasRight ? (left + right) / 2 : (hasLeft ? left : right)
    }
    guard level.isFinite, (0...1).contains(level) else { return kAudioObjectUnknown }
    var muted: UInt32 = 0
    _ = readAudioProperty(device, kAudioDevicePropertyMute, scope: output, into: &muted)
    scalar.pointee = muted != 0 ? 0 : level
    return device
}
