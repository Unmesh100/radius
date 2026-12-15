import AppKit
import XCTest

@testable import RadiusNativeTabs

final class RadiusNativeOmniboxSessionTests: XCTestCase {
  private let anchor = RadiusNativeBrowserGeometryRect(
    x: 200,
    y: 8,
    width: 700,
    height: 456
  )

  @MainActor
  func testSiteSearchInAddressAndNewTabEditors() throws {
    func descendants(_ view: NSView) -> [NSView] {
      view.subviews.flatMap { [$0] + descendants($0) }
    }
    for palette in [false, true] {
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 600),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let editor = RadiusNativeOmniboxEditorView(frame: .zero)
      editor.commandPalette = palette
      window.contentView?.addSubview(editor)
      // AppKit attaches the backing layer tree when the window is ordered.
      window.setFrameOrigin(NSPoint(x: -2000, y: -2000))
      window.orderBack(nil)
      window.displayIfNeeded()
      let wiki = RadiusAddressFieldSite(id: "wiki", name: "Wikipedia", keywords: ["wikipedia", "wikipedia.org"],
        color: "#445566", recent: [])
      var response: RadiusNativeOmniboxResponse?
      XCTAssertTrue(editor.show(request: .init(promptId: "search",
        siteSearch: .init(space: false, sites: [wiki]), anchorRect: anchor,
        initialValue: palette ? "" : "https://example.test", actionsTabEnabled: true),
        onInput: { _ in }, onResolve: { response = $0 }))
      let fieldEditor = try XCTUnwrap(window.firstResponder as? NSTextView)
      fieldEditor.insertText("wi", replacementRange: NSRange(location: 0, length: (fieldEditor.string as NSString).length))
      let address = RadiusNativeOmniboxSuggestion(id: "wiki-address", title: "Wikipedia",
        url: "https://wikipedia.org", fillIntoEdit: "wikipedia.org", inlineAutocompletion: "kipedia.org",
        allowedToBeDefaultMatch: true)
      XCTAssertTrue(editor.update(.init(suggestions: [address], defaultIndex: 0, defaultMatchChanged: true)))
      XCTAssertEqual(fieldEditor.string, "wikipedia.org")
      // Moving the caret relinquishes the selected autocomplete suffix.
      fieldEditor.setSelectedRange(NSRange(location: 2, length: 0))
      editor.layoutSubtreeIfNeeded()
      let offer = try XCTUnwrap(descendants(editor).first { $0.accessibilityIdentifier() == "radius.omnibar.site-offer" } as? NSTextField)
      XCTAssertFalse(offer.isHiddenOrHasHiddenAncestor)
      XCTAssertEqual(offer.stringValue, "Search Wikipedia")
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertTab(_:))))
      editor.layoutSubtreeIfNeeded()
      let badge = try XCTUnwrap(descendants(editor).compactMap { $0 as? RadiusNativeOmniboxActionsBadge }.first)
      XCTAssertFalse(badge.isHiddenOrHasHiddenAncestor)
      XCTAssertNil(badge.layer?.animation(forKey: "siteActivation"))
      let hop = editor.layer?.animation(forKey: "siteActivation") as? CAKeyframeAnimation
      if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
        XCTAssertNil(hop)
      } else {
        XCTAssertTrue(try XCTUnwrap(hop).isAdditive)
        XCTAssertEqual(hop?.values?.last as? Int, 0)
      }
      XCTAssertTrue(offer.isHidden)
      XCTAssertEqual((window.firstResponder as? NSTextView)?.string, "")
      XCTAssertEqual(badge.accessibilityLabel(), "Wikipedia mode")
      XCTAssertGreaterThan(badge.frame.width, badge.frame.height)
      XCTAssertNil(response)
      XCTAssertEqual(editor.debugTextValue, "")
      XCTAssertTrue(editor.debugTextFieldIsFirstResponder)
      fieldEditor.insertText("Ada Lovelace", replacementRange: fieldEditor.selectedRange())
      XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertNewline(_:))))
      XCTAssertEqual(response?.siteId, "wiki")
      XCTAssertEqual(response?.value, "Ada Lovelace")
    }
  }

  @MainActor
  func testBackspaceFromEmptySiteSearchRestoresCaretAfterTrigger() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 800, height: 600),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let editor = RadiusNativeOmniboxEditorView(frame: .zero)
    window.contentView?.addSubview(editor)
    let site = RadiusAddressFieldSite(id: "x", name: "X", keywords: ["twitter"], color: "#000000", recent: [])
    XCTAssertTrue(editor.show(request: .init(promptId: "restore", siteSearch: .init(space: false, sites: [site]),
      anchorRect: anchor, initialValue: ""), onInput: { _ in }, onResolve: { _ in }))
    let field = try XCTUnwrap(window.firstResponder as? NSTextView)
    field.insertText("twit", replacementRange: field.selectedRange())
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.insertTab(_:))))
    XCTAssertTrue(editor.debugPerformCommand(#selector(NSResponder.deleteBackward(_:))))
    XCTAssertEqual(field.string, "twit")
    XCTAssertEqual(field.selectedRange(), NSRange(location: 4, length: 0))
    XCTAssertTrue(editor.update(.init(suggestions: [suggestion(id: "x", title: "Twitter")])))
    field.insertText("ter", replacementRange: field.selectedRange())
    XCTAssertEqual(field.string, "twitter")
  }

  func testUnrelatedHistoryCompletionPreservesTypedSitePrefix() throws {
    let docs = RadiusAddressFieldSite(id: "docs", name: "Team Docs", keywords: ["team docs", "docs.example"],
      minimumPrefixLength: 3, color: "#445566", recent: [])
    var session = RadiusNativeOmniboxSession(request: .init(promptId: "search",
      siteSearch: .init(space: false, sites: [docs]), anchorRect: anchor, initialValue: ""))
    _ = session.edit(displayValue: "team")
    let history = RadiusNativeOmniboxSuggestion(id: "history", title: "Teammates",
      url: "https://teammates.example", fillIntoEdit: "teammates.example", inlineAutocompletion: "mates.example",
      allowedToBeDefaultMatch: true)
    XCTAssertTrue(session.apply(.init(suggestions: [history], defaultIndex: 0, defaultMatchChanged: true)))
    XCTAssertEqual(session.inlineCompletionSuffix, "mates.example")
    XCTAssertEqual(session.matchingSite?.id, docs.id)
  }

  func testSiteSearchActivationHistoryAndStaleReplies() throws {
    let wiki = RadiusAddressFieldSite(id: "wiki", name: "Wikipedia", keywords: ["wiki", "wikipedia"],
      color: "#445566", recent: ["Ada Lovelace"])
    for space in [false, true] {
      var session = RadiusNativeOmniboxSession(request: .init(promptId: "test",
        siteSearch: .init(space: space, sites: [wiki]), anchorRect: anchor, initialValue: ""))
      _ = session.edit(displayValue: "Wiki")
      XCTAssertEqual(session.matchingSite?.id, "wiki")
      if space {
        _ = session.edit(displayValue: "Wiki ")
      } else {
        _ = session.edit(displayValue: "Wiki ")
        XCTAssertNil(session.activeSite)
        _ = session.edit(displayValue: "Wiki")
        let site = try XCTUnwrap(session.matchingSite)
        _ = session.enterSite(site)
      }
      XCTAssertEqual(session.scope?.label, "Search Wikipedia")
      XCTAssertFalse(session.apply(.init(suggestions: [])))
      XCTAssertEqual(session.submitResponse()?.value, "")
      XCTAssertEqual(session.suggestions.first?.title, "Ada Lovelace")
      _ = session.moveSelection(by: 1)
      XCTAssertEqual(session.submitResponse()?.value, "Ada Lovelace")
      _ = session.edit(displayValue: "C++")
      XCTAssertEqual(session.submitResponse()?.siteId, "wiki")
      XCTAssertEqual(session.submitResponse()?.value, "C++")
      _ = session.edit(displayValue: "")
      _ = session.clearScope(preservingDisplayValue: false)
      XCTAssertEqual(session.displayValue, "Wiki")
    }
  }

  func testSuggestionsStayHiddenUntilTheUserEdits() {
    var session = makeSession(initialValue: "https://radius.test")
    XCTAssertTrue(
      session.apply(
        .init(
          suggestions: [suggestion(id: "one", title: "Radius")],
          resultSeq: 1,
          sessionId: "session"
        )))
    XCTAssertTrue(session.suggestions.isEmpty)

    _ = session.edit(displayValue: "rad")
    XCTAssertTrue(
      session.apply(
        .init(
          suggestions: [suggestion(id: "one", title: "Radius")],
          resultSeq: 2,
          sessionId: "session"
        )))
    XCTAssertEqual(session.suggestions.map(\.id), ["one"])
    XCTAssertEqual(session.selectedIndex, 0)
  }

  func testSequenceAndSessionFenceProtectPresentedResults() {
    var session = makeSession()
    _ = session.edit(displayValue: "r")
    XCTAssertTrue(
      session.apply(
        .init(
          suggestions: [suggestion(id: "new", title: "New")],
          resultSeq: 4,
          sessionId: "a"
        )))
    XCTAssertFalse(
      session.apply(
        .init(
          suggestions: [suggestion(id: "stale", title: "Stale")],
          resultSeq: 3,
          sessionId: "a"
        )))
    XCTAssertEqual(session.suggestions.map(\.id), ["new"])
    XCTAssertTrue(
      session.apply(
        .init(
          suggestions: [suggestion(id: "replacement", title: "Replacement")],
          resultSeq: 1,
          sessionId: "b"
        )))
    XCTAssertEqual(session.suggestions.map(\.id), ["replacement"])
  }

  func testArrowSelectionPreviewsWithoutLosingLiteralInput() {
    var session = makeSession()
    _ = session.edit(displayValue: "rad")
    _ = session.apply(
      .init(suggestions: [
        suggestion(id: "one", title: "Radius", fill: "radius.com"),
        suggestion(id: "two", title: "Radio", fill: "radio.test"),
      ]))

    let event = session.moveSelection(by: 1)
    XCTAssertEqual(session.rawValue, "radio.test")
    XCTAssertEqual(session.userTypedRawValue, "rad")
    XCTAssertEqual(event?.type, "selection")
    XCTAssertEqual(event?.selectedSuggestion?.id, "two")

    session.restoreLiteralInput()
    XCTAssertEqual(session.rawValue, "rad")
  }

  func testScopeSeparatesDisplayAndRawValues() {
    let request = RadiusNativeOmniboxShowRequest(
      promptId: "prompt",
      anchorRect: anchor,
      initialValue: "tabs radius",
      scope: .init(keyword: "tabs", label: "Tabs", placeholder: "Search tabs")
    )
    var session = RadiusNativeOmniboxSession(request: request)
    XCTAssertEqual(session.displayValue, "radius")
    let input = session.edit(displayValue: "swift")
    XCTAssertEqual(input.value, "tabs swift")
  }

  func testClearingAnEmptyScopeReturnsToAnUnscopedEmptyEdit() {
    var session = RadiusNativeOmniboxSession(
      request: .init(
        promptId: "prompt",
        anchorRect: anchor,
        initialValue: "tabs ",
        scope: .init(keyword: "tabs", label: "Tabs", placeholder: "Search tabs")
      ))

    let event = session.clearScope(preservingDisplayValue: false)

    XCTAssertNil(session.scope)
    XCTAssertEqual(session.rawValue, "")
    XCTAssertEqual(session.displayValue, "")
    XCTAssertEqual(event.value, "")
    XCTAssertEqual(event.preventInlineAutocomplete, true)
  }

  func testSubmissionCarriesStableNativeSuggestionIdentity() {
    var session = makeSession()
    _ = session.edit(displayValue: "rad")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "match",
          title: "Radius",
          url: "https://radius.test",
          fillIntoEdit: "radius.test",
          type: "url",
          requestId: "request",
          nativeLineIndex: 7
        )
      ]))

    let response = session.submitResponse()
    XCTAssertEqual(response?.action, "submit")
    XCTAssertEqual(response?.value, "https://radius.test")
    XCTAssertEqual(response?.selectedSuggestion?.id, "match")
    XCTAssertEqual(response?.selectedSuggestion?.requestId, "request")
    XCTAssertEqual(response?.selectedSuggestion?.nativeLineIndex, 7)
  }

  func testInlineCompletionUsesChromiumCandidateWithoutCommittingIt() {
    var session = makeSession()
    _ = session.edit(displayValue: "rad")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "match",
          title: "Radius",
          url: "https://www.radius.com",
          fillIntoEdit: "https://www.radius.com",
          inlineAutocompletion: "ius.com"
        )
      ]))
    XCTAssertEqual(session.inlineCompletionSuffix, "ius.com")
    XCTAssertEqual(session.rawValue, "rad")
  }

  func testTabFirstConfirmsAnOpenTabSuggestion() {
    var session = makeSession()
    _ = session.edit(displayValue: "radius")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "tab",
          title: "Radius",
          url: "https://radius.test",
          type: "open-tab",
          requestId: "request"
        )
      ]))
    XCTAssertTrue(session.confirmSelectedTabSwitchIfAvailable())
    XCTAssertEqual(session.submitResponse()?.selectedSuggestion?.tabSwitchConfirmed, true)
  }

  func testActionSubmissionPreservesTheOriginalActionIndex() {
    var session = makeSession()
    _ = session.edit(displayValue: "radius")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "tab",
          title: "Radius",
          url: "https://radius.test",
          type: "open-tab",
          actionHints: ["", "Switch to this tab", "Dismiss"]
        )
      ]))

    let response = session.submitActionResponse(suggestionIndex: 0, actionIndex: 1)

    XCTAssertEqual(response?.value, "https://radius.test")
    XCTAssertEqual(response?.selectedSuggestion?.id, "tab")
    XCTAssertEqual(response?.selectedSuggestion?.actionIndex, 1)
    XCTAssertEqual(response?.selectedSuggestion?.tabSwitchConfirmed, true)
    XCTAssertNil(session.submitActionResponse(suggestionIndex: 0, actionIndex: 0))
  }

  func testTabAcceptsInlineCompletionWhenNoTabSwitchIsAvailable() {
    var session = makeSession()
    _ = session.edit(displayValue: "rad")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "match",
          title: "Radius",
          url: "https://www.radius.com",
          inlineAutocompletion: "ius.com"
        )
      ]))
    let event = session.acceptInlineCompletion()
    XCTAssertEqual(event?.value, "radius.com")
    XCTAssertEqual(event?.preventInlineAutocomplete, true)
    XCTAssertEqual(session.rawValue, "radius.com")
  }

  func testTabActivatesKeywordHintAfterOtherTabBehaviorsDecline() {
    var session = makeSession()
    _ = session.edit(displayValue: "tabs")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "keyword",
          title: "Search Tabs",
          url: "",
          fillIntoEdit: "tabs ",
          type: "keyword-hint",
          keyword: "tabs",
          keywordHint: true,
          keywordPlaceholder: "Search tabs"
        )
      ]))
    let event = session.activateKeywordHintIfAvailable()
    XCTAssertEqual(event?.keywordHintActivated, true)
    XCTAssertEqual(event?.value, "tabs ")
    XCTAssertEqual(event?.scopeActive, true)
    XCTAssertEqual(event?.scopeChanged, true)
    XCTAssertEqual(event?.keywordModeEntryMethod, "tab")
    XCTAssertEqual(event?.scope?.keyword, "tabs")
    XCTAssertEqual(session.scope?.keyword, "tabs")
    XCTAssertEqual(session.displayValue, "")
  }

  func testSpaceActivatesCachedKeywordScopeInsideTheNativeSession() {
    var session = makeSession()
    _ = session.edit(displayValue: "tabs")
    _ = session.apply(
      .init(suggestions: [
        RadiusNativeOmniboxSuggestion(
          id: "keyword",
          title: "Search Tabs",
          subtitle: "Press Tab to search Tabs",
          url: "",
          fillIntoEdit: "tabs ",
          type: "keyword-hint",
          keyword: "tabs",
          keywordMode: true,
          keywordHint: true,
          keywordPlaceholder: "Search tabs"
        )
      ]))

    let event = session.edit(displayValue: "tabs ")

    XCTAssertEqual(event.scopeActive, true)
    XCTAssertEqual(event.scopeChanged, true)
    XCTAssertEqual(event.keywordModeEntryMethod, "space-at-end")
    XCTAssertEqual(event.scope?.keyword, "tabs")
    XCTAssertEqual(event.scope?.label, "Tabs")
    XCTAssertEqual(session.displayValue, "")
  }

  func testLocalScopeActivationDoesNotDependOnChromiumSuggestions() {
    var session = makeSession()

    let event = session.edit(displayValue: "@tabs ")

    XCTAssertEqual(event.scopeActive, true)
    XCTAssertEqual(event.scope?.keyword, "@tabs")
    XCTAssertEqual(event.scope?.label, "Search Tabs")
    XCTAssertEqual(session.displayValue, "")
  }

  private func makeSession(initialValue: String = "") -> RadiusNativeOmniboxSession {
    RadiusNativeOmniboxSession(
      request: .init(
        promptId: "prompt",
        anchorRect: anchor,
        initialValue: initialValue
      ))
  }

  private func suggestion(
    id: String,
    title: String,
    fill: String? = nil
  ) -> RadiusNativeOmniboxSuggestion {
    RadiusNativeOmniboxSuggestion(
      id: id,
      title: title,
      url: fill ?? title,
      fillIntoEdit: fill
    )
  }
}
