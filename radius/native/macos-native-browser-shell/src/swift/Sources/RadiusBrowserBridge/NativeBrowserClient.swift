import CElectronNativeBrowser
import Darwin
import Foundation

public struct NativeBrowserSnapshot: Equatable, Sendable {
  fileprivate let owner: UUID
  public let modelRevision: UInt64
  public let layoutRevision: UInt64
  public let windowSessionID: Int32
  public let activeWebContentsID: Int32
  public let tabCount: UInt32
  // Nil for the compact V1 command receipt; known for catalog observations.
  public let presentationRevision: UInt64?

  init(_ value: ElectronNativeBrowserStateV1, owner: UUID, presentationRevision: UInt64? = nil) {
    self.owner = owner
    modelRevision = value.model_revision
    layoutRevision = value.layout_revision
    windowSessionID = value.window_session_id
    activeWebContentsID = value.active_web_contents_id
    tabCount = value.tab_count
    self.presentationRevision = presentationRevision
  }
}

public struct NativeBrowserFailure: Error, Equatable {
  public let code: UInt32
  init(_ code: UInt32) { self.code = code }
}

public enum NativeBrowserClientError: Error, Equatable {
  case missingCapability
  case invalidABI
  case closed
  case commandSequenceExhausted
  case wrongClient
  case observationInvalidated
}

public struct NativeBrowserActivation {
  // Token ties a replayable request to the handle that allocated its id. Two
  // clients/windows must not accidentally reuse each other's command sequences.
  fileprivate let owner: UUID
  fileprivate let command: ElectronNativeBrowserActivateV1
  public var commandID: UInt64 { command.command_id }
}

public struct NativeBrowserCommandOutcome: Sendable {
  public let status: UInt32
  public let changed: Bool
  public let replayed: Bool
  // A replay is the original receipt, not necessarily the current model. Never
  // install it as a newer projection without checking its revisions.
  public let snapshot: NativeBrowserSnapshot?
  public var succeeded: Bool { status == UInt32(ELECTRON_NATIVE_BROWSER_OK) }
  /// A status fact, not permission to retry or ignore a rejected command.
  public var isStaleRevision: Bool { status == UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION) }
}

@MainActor private final class ObservationContext {
  nonisolated let owner: UUID
  weak var client: NativeBrowserClient?
  init(owner: UUID) { self.owner = owner }
}

private let receiveObservation: ElectronNativeBrowserCatalogObserverV1 = { context, status, state, revision in
  guard let context else { return }
  let box = Unmanaged<ObservationContext>.fromOpaque(context).takeUnretainedValue()
  let value = state?.pointee
  // The public ABI requires browser UI-thread delivery. Do not hop to another
  // task while retaining borrowed C state/context pointers.
  MainActor.assumeIsolated {
    box.client?.receive(status: status, state: value, presentationRevision: revision)
  }
}

private let receiveCloseEvent: ElectronNativeBrowserCloseObserverV1 = { context, event in
  guard let context, let value = event?.pointee else { return }
  let box = Unmanaged<ObservationContext>.fromOpaque(context).takeUnretainedValue()
  MainActor.assumeIsolated { box.client?.receiveClose(value) }
}

public struct NativeBrowserPaneColor: Equatable, Sendable {
  public let tabID: Int32
  public let argb: UInt32?
  public let generation: UInt64
  public let sequence: UInt64
}

private let receivePaneColor: ElectronNativeBrowserPaneColorObserverV1 = { context, event in
  guard let context, let value = event?.pointee else { return }
  let box = Unmanaged<ObservationContext>.fromOpaque(context).takeUnretainedValue()
  let color = NativeBrowserPaneColor(tabID: value.web_contents_id,
    argb: value.valid == 0 ? nil : value.argb, generation: value.generation, sequence: value.sequence)
  MainActor.assumeIsolated { box.client?.onPaneColor?(color) }
}

private let receiveNavigationDispatchEvent: ElectronNativeBrowserNavigationCommandObserverV1 = { context, id, result in
  guard let context, let result = result?.pointee else { return }
  let box = Unmanaged<ObservationContext>.fromOpaque(context).takeUnretainedValue()
  MainActor.assumeIsolated { box.client?.receiveNavigationDispatch(id, result: result) }
}

private let receiveNavigationDecisionEvent: ElectronNativeBrowserDecisionObserverV1 = { context, event in
  guard let context, let event else { return }
  let box = Unmanaged<ObservationContext>.fromOpaque(context).takeUnretainedValue()
  let id = event.pointee.request_id
  let delivery = Result { try NativeBrowserDecisionDelivery(event.pointee, owner: box.owner) }
  MainActor.assumeIsolated { box.client?.receiveNavigationDecision(delivery, id: id) }
}

// Opaque C ownership never leaves this actor. The client can schedule this
// Sendable actor-owned object for cleanup without transferring raw pointers or
// relying on isolated-deinit back-deployment from a synchronous AppKit stack.
@MainActor private final class NativeBrowserLifetime {
  let api: ElectronNativeBrowserAPIv1
  var host: OpaquePointer?
  var observationContext: UnsafeMutableRawPointer?
  var decisionSession: NativeBrowserDecisionSession?

  init(api: ElectronNativeBrowserAPIv1, host: OpaquePointer) {
    self.api = api
    self.host = host
  }

  func close() throws {
    guard let host else { return }
    let status = api.close!(host)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
    self.host = nil
    decisionSession?.invalidate()
    decisionSession = nil
    if let observationContext {
      Unmanaged<ObservationContext>.fromOpaque(observationContext).release()
      self.observationContext = nil
    }
  }

  func finishLifetime() {
    do { try close() }
    catch { preconditionFailure("Native browser lifetime ended before native work drained: \(error)") }
  }
}

/// Owns one native fork handle, not a tab model. Never dispatches via JS/React.
/// Window lifecycle must explicitly close this client on the main actor.
@MainActor
public final class NativeBrowserClient {
  public typealias Observation = Result<NativeBrowserSnapshot, NativeBrowserFailure>
  public var onObservation: ((Observation) -> Void)?
  public var onPaneColor: ((NativeBrowserPaneColor) -> Void)?
  private let api: ElectronNativeBrowserAPIv1
  private let lifetime: NativeBrowserLifetime
  private nonisolated let finishLifetime: @MainActor @Sendable () -> Void
  private var host: OpaquePointer? { lifetime.host }
  private let identity = UUID()
  private var nextCommandID: UInt64 = 1
  private var observationContext: UnsafeMutableRawPointer? {
    get { lifetime.observationContext }
    set { lifetime.observationContext = newValue }
  }
  private var pendingCloses: [UInt64: PendingNativeBrowserClose] = [:]
  private var pendingNavigation: [UInt64: PendingNativeBrowserNavigation] = [:]
  private var shutdownTask: Task<Void, any Error>?
  private var closeDrain: CheckedContinuation<Void, Never>?
  private var decisionSession: NativeBrowserDecisionSession? {
    get { lifetime.decisionSession }
    set { lifetime.decisionSession = newValue }
  }

  public convenience init(nativeContentView: UnsafeMutableRawPointer) throws {
    // RTLD_DEFAULT: only a public export already loaded in this process. Do not
    // dlopen a second Electron runtime or search for private mangled symbols.
    let defaultScope = UnsafeMutableRawPointer(bitPattern: -2)
    let symbol = dlsym(defaultScope, "ElectronNativeBrowserBridgeGetAPI")
    try self.init(nativeContentView: nativeContentView,
      getAPI: symbol.map { unsafeBitCast($0, to: ElectronNativeBrowserGetAPIFn.self) })
  }

  // Deterministic test seam: other test bundles may export a capability-only
  // provider, so the process-wide symbol table is not necessarily empty.
  convenience init(nativeContentView: UnsafeMutableRawPointer, getAPI: ElectronNativeBrowserGetAPIFn?) throws {
    guard let getAPI else {
      throw NativeBrowserClientError.missingCapability
    }
    guard let pointer = getAPI(UInt32(ELECTRON_NATIVE_BROWSER_ABI_V1),
                              UInt32(Self.minimumAPISize)) else {
      throw NativeBrowserClientError.invalidABI
    }
    try self.init(nativeContentView: nativeContentView, api: Self.copyAPI(pointer))
  }

  // The corner extension is optional. Copy only the runtime's advertised
  // prefix; never read the appended fields from an older, shorter table.
  static var minimumAPISize: Int {
    MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.read_viewport_v2)!
  }
  static func copyAPI(_ pointer: UnsafePointer<ElectronNativeBrowserAPIv1>) throws -> ElectronNativeBrowserAPIv1 {
    let size = Int(UnsafeRawPointer(pointer).load(as: UInt32.self))
    guard size >= minimumAPISize else { throw NativeBrowserClientError.invalidABI }
    var table = ElectronNativeBrowserAPIv1()
    withUnsafeMutableBytes(of: &table) { destination in
      destination.copyBytes(from: UnsafeRawBufferPointer(start: pointer,
        count: min(size, destination.count)))
    }
    return table
  }

  // Testable ABI seam; production uses only the verified public symbol above.
  init(nativeContentView: UnsafeMutableRawPointer, api: ElectronNativeBrowserAPIv1) throws {
    let required = UInt64(ELECTRON_NATIVE_BROWSER_CAP_ACTIVATE | ELECTRON_NATIVE_BROWSER_CAP_MODEL_OBSERVATION | ELECTRON_NATIVE_BROWSER_CAP_TAB_CATALOG | ELECTRON_NATIVE_BROWSER_CAP_CREATE)
    guard api.abi_version == UInt32(ELECTRON_NATIVE_BROWSER_ABI_V1),
          api.struct_size >= Self.minimumAPISize,
          api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_CORNERS) == 0 ||
            (api.struct_size >= MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.move_pane)! &&
             api.read_viewport_v2 != nil && api.present_viewports_v2 != nil),
          api.capabilities & required == required,
          let open = api.open, api.close != nil, api.read_state != nil,
          api.observe != nil, api.activate != nil, api.copy_catalog != nil,
          api.catalog_view != nil, api.release_catalog != nil, api.observe_catalog != nil,
          api.create_tab != nil else {
      throw NativeBrowserClientError.invalidABI
    }
    self.api = api
    var opened: OpaquePointer?
    let status = open(nativeContentView, &opened)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK), let opened else {
      throw NativeBrowserFailure(status == UInt32(ELECTRON_NATIVE_BROWSER_OK)
                                 ? UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE) : status)
    }
    let lifetime = NativeBrowserLifetime(api: api, host: opened)
    self.lifetime = lifetime
    finishLifetime = { lifetime.finishLifetime() }
    let box = ObservationContext(owner: identity)
    box.client = self
    let context = Unmanaged.passRetained(box).toOpaque()
    observationContext = context
    let observationStatus = api.observe_catalog!(opened, receiveObservation, context)
    if observationStatus != UInt32(ELECTRON_NATIVE_BROWSER_OK) {
      try close()
      throw NativeBrowserFailure(observationStatus)
    }
  }

  nonisolated deinit {
    // Capture the independently owned cleanup closure, never deinitializing
    // self. A worker's last release queues exactly one main-actor cleanup.
    // Synchronous AppKit destruction must not enter Swift's isolated-deinit
    // back-deployment trampoline (which crashes outside a task on this lane).
    let finish = finishLifetime
    if Thread.isMainThread {
      MainActor.assumeIsolated { finish() }
    } else {
      Task { @MainActor in finish() }
    }
  }

  public func close() throws {
    try lifetime.close()
    onObservation = nil
    onPaneColor = nil
  }

  /// Paint-only subscription; an empty list stops pixel work without changing
  /// selection, viewport ownership or the independent catalog observer.
  public func observePaneColors(tabIDs: [Int32]) throws {
    guard let host else { throw NativeBrowserClientError.closed }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_COLORS) != 0,
      let observe = api.observe_pane_colors else { throw NativeBrowserClientError.missingCapability }
    let status = tabIDs.withUnsafeBufferPointer {
      observe(host, $0.baseAddress, UInt32($0.count), receivePaneColor, observationContext)
    }
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
  }

  public func paneColorStats() throws -> ElectronNativeBrowserPaneColorStatsV1 {
    guard let host else { throw NativeBrowserClientError.closed }
    guard let read = api.read_pane_color_stats else { throw NativeBrowserClientError.missingCapability }
    var stats = ElectronNativeBrowserPaneColorStatsV1()
    let status = read(host, &stats)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
    return stats
  }

  /// Explicit window handoff. No default handler, renderer fallback, or automatic
  /// acceptance; the owner supplies native UI and surfaces failures/completion.
  public func acquireNavigationDecisions(
    resolve: @escaping @MainActor (NativeBrowserNavigationDecision) async throws -> NativeBrowserNavigationDecisionAnswer,
    onCompletion: @escaping @MainActor (NativeBrowserNavigationDecisionCompletion) -> Void,
    onFailure: @escaping @MainActor (UInt64, any Error) -> Void
  ) throws {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard decisionSession == nil else { throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_BUSY)) }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_DECISIONS) != 0,
          let acquire = api.acquire_navigation_decisions,
          api.reply_navigation_decision != nil, api.release_navigation_decisions != nil else {
      throw NativeBrowserClientError.missingCapability
    }
    let session = NativeBrowserDecisionSession(handler: resolve, failure: onFailure, completion: onCompletion) { [weak self] id, answer in
      guard let self, let host = self.host else { return UInt32(ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED) }
      return self.api.reply_navigation_decision!(host, id, answer)
    }
    decisionSession = session
    let status = acquire(host, receiveNavigationDecisionEvent, observationContext)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else {
      session.invalidate()
      decisionSession = nil
      throw NativeBrowserFailure(status)
    }
  }

  public func releaseNavigationDecisions() throws {
    guard let host else { throw NativeBrowserClientError.closed }
    guard let session = decisionSession else { return }
    let status = api.release_navigation_decisions!(host)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
    session.invalidate()
    decisionSession = nil
  }

  fileprivate func receiveNavigationDecision(_ delivery: Result<NativeBrowserDecisionDelivery, any Error>, id: UInt64) {
    guard let session = decisionSession else { return }
    do {
      switch try delivery.get() {
      case .completed(let value): session.complete(value)
      case .requested(let wire): session.receive(wire)
      }
    } catch {
      session.invalid(id, error: error)
    }
  }

  public func navigation(_ action: NativeBrowserNavigationAction,
                         expecting navigation: NativeBrowserNavigation) throws -> NativeBrowserNavigationRequest {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard navigation.snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    try requireNavigationCommandCapability()
    guard decisionSession != nil else { throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_UNAVAILABLE)) }
    guard navigation.webContentsID > 0, navigation.navigationRevision > 0 else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    let bytes = try NavigationCommandBytes(action: action, navigation: navigation)
    return NativeBrowserNavigationRequest(owner: identity, commandID: try allocateCommandID(),
      webContentsID: navigation.webContentsID, action: action,
      modelRevision: navigation.snapshot.modelRevision, layoutRevision: navigation.snapshot.layoutRevision,
      navigationRevision: navigation.navigationRevision, document: navigation.document, bytes: bytes)
  }

  public func execute(_ request: NativeBrowserNavigationRequest) async throws -> NativeBrowserNavigationDispatch {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    try requireNavigationCommandCapability()
    try Task.checkCancellation()
    guard pendingNavigation[request.commandID] == nil else {
      return .init(status: UInt32(ELECTRON_NATIVE_BROWSER_BUSY), disposition: .notDispatched,
                   replayed: false, snapshot: nil, navigationRevision: nil)
    }
    // A completed replay can be read after lease release. The native provider
    // still requires ownership for any new dispatch; Swift never falls back.
    defer { withExtendedLifetime(self) {} }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        pendingNavigation[request.commandID] = PendingNativeBrowserNavigation(request: request, continuation: continuation)
        var result = ElectronNativeBrowserNavigationCommandResultV1()
        let status = request.withCommand {
          api.navigate!(host, $0, receiveNavigationDispatchEvent, observationContext, &result)
        }
        if status != UInt32(ELECTRON_NATIVE_BROWSER_PENDING) {
          finishNavigation(request.commandID, result: Result {
            guard status == result.command.status else { throw NativeBrowserClientError.invalidABI }
            return try NativeBrowserNavigationDispatch(result, owner: identity)
          })
        }
      }
    } onCancel: {
      Task { @MainActor [weak self] in _ = try? self?.cancel(request) }
    }
  }

  /// Cancellation only applies before native dispatch. After that boundary,
  /// await the dispatch receipt and issue a fresh, explicit stop if desired.
  public func cancel(_ request: NativeBrowserNavigationRequest) throws -> Bool {
    guard let host else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    try requireNavigationCommandCapability()
    let status = api.cancel_navigation!(host, request.commandID)
    if status == UInt32(ELECTRON_NATIVE_BROWSER_OK) { return true }
    if status == UInt32(ELECTRON_NATIVE_BROWSER_BUSY) || status == UInt32(ELECTRON_NATIVE_BROWSER_COMMAND_EXPIRED) { return false }
    throw NativeBrowserFailure(status)
  }

  private func requireNavigationCommandCapability() throws {
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_COMMANDS) != 0,
          api.navigate != nil, api.cancel_navigation != nil else { throw NativeBrowserClientError.missingCapability }
  }

  fileprivate func receiveNavigationDispatch(_ id: UInt64, result: ElectronNativeBrowserNavigationCommandResultV1) {
    finishNavigation(id, result: Result { try NativeBrowserNavigationDispatch(result, owner: identity) })
  }

  private func finishNavigation(_ id: UInt64, result: Result<NativeBrowserNavigationDispatch, any Error>) {
    guard let pending = pendingNavigation.removeValue(forKey: id) else { return }
    pending.continuation.resume(with: result)
    resumeCommandDrainIfReady()
  }

  private func resumeCommandDrainIfReady() {
    guard pendingNavigation.isEmpty, pendingCloses.isEmpty else { return }
    let drain = closeDrain
    closeDrain = nil
    drain?.resume()
  }

  /// Cancel reversible closes/policy waits, await their actual terminal receipts, then
  /// release the native handle. A close past its commit boundary must finish;
  /// task cancellation cannot retroactively undo or disguise that mutation.
  public func shutdown() async throws {
    if let shutdownTask { return try await shutdownTask.value }
    let task = Task { @MainActor [self] in
      for pending in Array(pendingCloses.values) { _ = try? cancel(pending.request) }
      for pending in Array(pendingNavigation.values) { _ = try? cancel(pending.request) }
      if !pendingCloses.isEmpty || !pendingNavigation.isEmpty {
        await withCheckedContinuation { continuation in closeDrain = continuation }
      }
      try close()
    }
    shutdownTask = task
    defer { shutdownTask = nil }
    try await task.value
  }

  public func closing(_ webContentsID: Int32,
                      expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserClosing {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard webContentsID > 0 else { throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT)) }
    try requireCloseCapability()
    return NativeBrowserClosing(owner: identity, commandID: try allocateCommandID(),
      webContentsID: webContentsID, modelRevision: snapshot.modelRevision, layoutRevision: snapshot.layoutRevision)
  }

  public func execute(_ request: NativeBrowserClosing,
                      confirmBeforeUnload: @escaping @MainActor (NativeBrowserBeforeUnloadPrompt) async -> Bool) async throws -> NativeBrowserCommandOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    try requireCloseCapability()
    try Task.checkCancellation()
    guard pendingCloses[request.commandID] == nil else {
      return NativeBrowserCommandOutcome(status: UInt32(ELECTRON_NATIVE_BROWSER_BUSY),
        changed: false, replayed: false, snapshot: nil)
    }
    // The native callback's context is borrowed until completion. Keep this
    // client alive across the suspension, including worker-last-release cases.
    defer { withExtendedLifetime(self) {} }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let pending = PendingNativeBrowserClose(request: request,
          confirm: confirmBeforeUnload, continuation: continuation)
        pendingCloses[request.commandID] = pending
        var command = request.command
        var result = ElectronNativeBrowserCommandResultV1()
        let status = api.close_tab!(host, &command, receiveCloseEvent, observationContext, &result)
        if status != UInt32(ELECTRON_NATIVE_BROWSER_PENDING) {
          finishClose(request.commandID, result: status == result.status
            ? .success(outcome(result)) : .failure(NativeBrowserClientError.invalidABI))
        }
      }
    } onCancel: {
      Task { @MainActor [weak self] in _ = try? self?.cancel(request) }
    }
  }

  /// Returns false if cancellation is too late or the operation has finished.
  /// Accepted cancellation is delivered through the original execute result.
  public func cancel(_ request: NativeBrowserClosing) throws -> Bool {
    guard let host else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    try requireCloseCapability()
    let status = api.cancel_close!(host, request.commandID)
    if status == UInt32(ELECTRON_NATIVE_BROWSER_OK) {
      pendingCloses[request.commandID]?.confirmationTask?.cancel()
      return true
    }
    if status == UInt32(ELECTRON_NATIVE_BROWSER_BUSY) || status == UInt32(ELECTRON_NATIVE_BROWSER_COMMAND_EXPIRED) {
      return false
    }
    throw NativeBrowserFailure(status)
  }

  private func requireCloseCapability() throws {
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_CLOSE) != 0,
          api.close_tab != nil, api.reply_close != nil, api.cancel_close != nil else {
      throw NativeBrowserClientError.missingCapability
    }
  }

  fileprivate func receiveClose(_ event: ElectronNativeBrowserCloseEventV1) {
    guard let pending = pendingCloses[event.command_id] else { return }
    if event.kind == UInt32(ELECTRON_NATIVE_CLOSE_COMPLETED) {
      finishClose(event.command_id, result: event.result.status == UInt32(ELECTRON_NATIVE_BROWSER_PENDING)
        ? .failure(NativeBrowserClientError.invalidABI) : .success(outcome(event.result)))
      return
    }
    guard event.kind == UInt32(ELECTRON_NATIVE_CLOSE_CONFIRMATION_REQUIRED),
          event.result.status == UInt32(ELECTRON_NATIVE_BROWSER_PENDING),
          pending.confirmationTask == nil else {
      _ = try? cancel(pending.request)
      return
    }
    let prompt = NativeBrowserBeforeUnloadPrompt(commandID: event.command_id,
      webContentsID: pending.request.webContentsID, windowSessionID: event.result.state.window_session_id)
    pending.confirmationTask = Task { @MainActor [weak self] in
      let allow = await pending.confirm(prompt)
      guard !Task.isCancelled, let self, let host = self.host,
            self.pendingCloses[prompt.commandID] === pending else { return }
      // A page with multiple frame handlers can request another confirmation.
      // Clear this completed UI task before replying into the native delegate.
      pending.confirmationTask = nil
      _ = self.api.reply_close!(host, prompt.commandID, allow ? 1 : 0)
    }
  }

  private func finishClose(_ id: UInt64, result: Result<NativeBrowserCommandOutcome, any Error>) {
    guard let pending = pendingCloses.removeValue(forKey: id) else { return }
    pending.confirmationTask?.cancel()
    pending.confirmationTask = nil
    pending.continuation.resume(with: result)
    resumeCommandDrainIfReady()
  }

  public func readSnapshot() throws -> NativeBrowserSnapshot {
    guard let host else { throw NativeBrowserClientError.closed }
    var state = ElectronNativeBrowserStateV1()
    let status = api.read_state!(host, &state)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
    return NativeBrowserSnapshot(state, owner: identity)
  }

  public func activation(of webContentsID: Int32,
                         expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserActivation {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    let command = ElectronNativeBrowserActivateV1(
      command_id: try allocateCommandID(), expected_model_revision: snapshot.modelRevision,
      expected_layout_revision: snapshot.layoutRevision, web_contents_id: webContentsID, reserved: 0)
    return NativeBrowserActivation(owner: identity, command: command)
  }

  /// index is in the shown native strip after removing all moving IDs.
  public func reordering(_ ids: [Int32], to index: Int32,
                         expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserReordering {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_REORDER) != 0,
          api.reorder_tabs != nil else { throw NativeBrowserClientError.missingCapability }
    guard !ids.isEmpty, ids.count <= Int(ELECTRON_NATIVE_BROWSER_MAX_REORDER_TABS),
          ids.allSatisfy({ $0 > 0 }), Set(ids).count == ids.count, index >= 0 else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    return NativeBrowserReordering(owner: identity, commandID: try allocateCommandID(),
      modelRevision: snapshot.modelRevision, layoutRevision: snapshot.layoutRevision, ids: ids, index: index)
  }

  public func execute(_ request: NativeBrowserReordering) throws -> NativeBrowserCommandOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_REORDER) != 0,
          let reorder = api.reorder_tabs else { throw NativeBrowserClientError.missingCapability }
    var result = ElectronNativeBrowserCommandResultV1()
    let status = request.withCommand { reorder(host, $0, &result) }
    guard status == result.status, result.changed <= 1, result.replayed <= 1,
          result.reserved == 0 else { throw NativeBrowserClientError.invalidABI }
    return outcome(result)
  }

  /// nil placement preserves an existing pin state, otherwise uses the native
  /// pinned/normal boundary. Explicit index is exact after removing the source
  /// collection; only Chromium expands it and validates collection boundaries.
  public func pinning(_ id: Int32, pinned: Bool, at index: Int32? = nil,
                      expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserPinning {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PIN) != 0,
          api.set_pinned != nil else { throw NativeBrowserClientError.missingCapability }
    guard id > 0, index == nil || index! >= 0 else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    return .init(owner: identity, command: .init(command_id: try allocateCommandID(),
      expected_model_revision: snapshot.modelRevision, expected_layout_revision: snapshot.layoutRevision,
      web_contents_id: id, index: index ?? -1,
      flags: pinned ? UInt32(ELECTRON_NATIVE_PIN_PINNED) : 0, reserved: 0))
  }

  public func execute(_ request: NativeBrowserPinning) throws -> NativeBrowserCommandOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PIN) != 0,
          let pin = api.set_pinned else { throw NativeBrowserClientError.missingCapability }
    var command = request.command, result = ElectronNativeBrowserCommandResultV1()
    let status = pin(host, &command, &result)
    guard status == result.status, result.changed <= 1, result.replayed <= 1,
          result.reserved == 0 else { throw NativeBrowserClientError.invalidABI }
    return outcome(result)
  }

  /// nil group explicitly removes native group membership. index is exact after
  /// removing the source's complete native split collection (or its single tab).
  public func grouping(_ id: Int32, into group: Int32?, at index: Int32,
                       expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserGrouping {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_MOVE) != 0,
          api.move_to_group != nil else { throw NativeBrowserClientError.missingCapability }
    guard id > 0, index >= 0, group == nil || group! > 0 else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    return .init(owner: identity, command: .init(command_id: try allocateCommandID(),
      expected_model_revision: snapshot.modelRevision, expected_layout_revision: snapshot.layoutRevision,
      web_contents_id: id, native_group_id: group ?? -1, index: index, reserved: 0))
  }

  public func execute(_ request: NativeBrowserGrouping) throws -> NativeBrowserCommandOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard request.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_MOVE) != 0,
          let move = api.move_to_group else { throw NativeBrowserClientError.missingCapability }
    var command = request.command, result = ElectronNativeBrowserCommandResultV1()
    let status = move(host, &command, &result)
    guard status == result.status, result.changed <= 1, result.replayed <= 1,
          result.reserved == 0 else { throw NativeBrowserClientError.invalidABI }
    return outcome(result)
  }

  public func updatingGroup(_ group: Int32, properties: NativeBrowserGroupProperties,
                            expecting shown: NativeBrowserSnapshot) throws -> NativeBrowserGroupUpdate {
    guard host != nil, shutdownTask == nil else {throw NativeBrowserClientError.closed}
    guard shown.owner == identity else {throw NativeBrowserClientError.wrongClient}
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_PROPERTIES) != 0,
          api.update_group != nil else {throw NativeBrowserClientError.missingCapability}
    guard group > 0 else {throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))}
    let title = try properties.validatedTitle()
    return .init(owner:identity,commandID:try allocateCommandID(),modelRevision:shown.modelRevision,
      layoutRevision:shown.layoutRevision,group:group,properties:properties,title:title)
  }

  public func execute(_ request: NativeBrowserGroupUpdate) throws -> NativeBrowserCommandOutcome {
    guard let host, shutdownTask == nil else {throw NativeBrowserClientError.closed}
    guard request.owner == identity else {throw NativeBrowserClientError.wrongClient}
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_PROPERTIES) != 0,
          let update = api.update_group else {throw NativeBrowserClientError.missingCapability}
    var result = ElectronNativeBrowserCommandResultV1()
    let status = request.withCommand {update(host,$0,&result)}
    guard status == result.status, result.changed <= 1, result.replayed <= 1, result.reserved == 0 else {
      throw NativeBrowserClientError.invalidABI
    }
    return outcome(result)
  }

  public func creatingGroup(_ ids: [Int32], properties: NativeBrowserGroupProperties = .init(),
                            at index: Int32? = nil, expecting shown: NativeBrowserSnapshot) throws -> NativeBrowserGroupCreation {
    guard host != nil, shutdownTask == nil else {throw NativeBrowserClientError.closed}
    guard shown.owner == identity else {throw NativeBrowserClientError.wrongClient}
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_CREATE) != 0,
          api.create_group != nil else {throw NativeBrowserClientError.missingCapability}
    guard !ids.isEmpty, ids.count <= Int(ELECTRON_NATIVE_BROWSER_MAX_REORDER_TABS),
      ids.allSatisfy({$0 > 0}), Set(ids).count == ids.count, index.map({$0 >= 0}) ?? true else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    let title = try properties.validatedTitle(allowEmptyPatch:true)
    return .init(owner:identity,commandID:try allocateCommandID(),modelRevision:shown.modelRevision,
      layoutRevision:shown.layoutRevision,ids:ids,index:index,properties:properties,title:title)
  }

  public func execute(_ request: NativeBrowserGroupCreation) throws -> NativeBrowserGroupCreationOutcome {
    guard let host, shutdownTask == nil else {throw NativeBrowserClientError.closed}
    guard request.owner == identity else {throw NativeBrowserClientError.wrongClient}
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_GROUP_CREATE) != 0,
          let create = api.create_group else {throw NativeBrowserClientError.missingCapability}
    var result = ElectronNativeBrowserGroupCreateResultV1()
    let status = request.withCommand {create(host,$0,&result)}
    guard status == result.command.status, result.reserved == 0,
      result.command.reserved == 0, result.command.changed <= 1, result.command.replayed <= 1,
      result.created_native_group_id >= -1,
      result.created_native_group_id <= 0 || result.command.changed == 1,
      status != UInt32(ELECTRON_NATIVE_BROWSER_OK) ||
        (result.created_native_group_id > 0 && result.command.changed == 1) else {
      throw NativeBrowserClientError.invalidABI
    }
    return .init(command:outcome(result.command),
      createdNativeGroupID:result.created_native_group_id > 0 ? result.created_native_group_id : nil)
  }

  private func allocateCommandID() throws -> UInt64 {
    guard nextCommandID != 0 else { throw NativeBrowserClientError.commandSequenceExhausted }
    let id = nextCommandID
    nextCommandID = nextCommandID == UInt64.max ? 0 : nextCommandID + 1
    return id
  }

  // Module-internal synchronous seam for the viewport extension. Borrowed
  // native handles never leave a call or cross an actor boundary.
  var viewportClientIdentity: UUID { identity }

  func withPaneAPI<T>(_ body: (ElectronNativeBrowserAPIv1, OpaquePointer) throws -> T) throws -> T {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard Self.hasPaneAPI(api) else { throw NativeBrowserClientError.missingCapability }
    return try body(api, host)
  }
  static func hasPaneAPI(_ api: ElectronNativeBrowserAPIv1) -> Bool {
    api.struct_size >= MemoryLayout<ElectronNativeBrowserAPIv1>.offset(of: \.observe_pane_colors)! &&
      api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG_CHROME) != 0 &&
      api.move_pane != nil && api.present_pane_drag != nil
  }
  public static var supportsPaneDrag: Bool {
    supportsPaneCapability(UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG_CHROME))
  }
  public static var supportsPaneInsertion: Bool {
    supportsPaneCapability(UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_INSERTION))
  }
  private static func supportsPaneCapability(_ capability: UInt64) -> Bool {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "ElectronNativeBrowserBridgeGetAPI") else { return false }
    let get = unsafeBitCast(symbol, to: ElectronNativeBrowserGetAPIFn.self)
    guard let pointer = get(UInt32(ELECTRON_NATIVE_BROWSER_ABI_V1), UInt32(minimumAPISize)),
      let api = try? copyAPI(pointer) else { return false }
    return hasPaneAPI(api) && api.capabilities & capability != 0
  }

  static func hasPaneTransitionAPI(_ api: ElectronNativeBrowserAPIv1) -> Bool {
    api.struct_size >= MemoryLayout<ElectronNativeBrowserAPIv1>.size &&
      api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_TRANSITION) != 0 &&
      api.present_pane_transition != nil
  }
  public static var supportsPaneTransition: Bool {
    supportsPaneTransitionCapability(UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_TRANSITION))
  }
  public static var supportsPaneResizeHandoff: Bool {
    supportsPaneTransitionCapability(UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_RESIZE_HANDOFF))
  }
  private static func supportsPaneTransitionCapability(_ capability: UInt64) -> Bool {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "ElectronNativeBrowserBridgeGetAPI") else { return false }
    let get = unsafeBitCast(symbol, to: ElectronNativeBrowserGetAPIFn.self)
    guard let pointer = get(UInt32(ELECTRON_NATIVE_BROWSER_ABI_V1), UInt32(minimumAPISize)),
      let api = try? copyAPI(pointer) else { return false }
    return hasPaneTransitionAPI(api) && api.capabilities & capability != 0
  }
  func withPaneTransitionAPI<T>(_ body: (ElectronNativeBrowserAPIv1, OpaquePointer) throws -> T) throws -> T {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard Self.hasPaneTransitionAPI(api) else { throw NativeBrowserClientError.missingCapability }
    return try body(api, host)
  }

  func withViewportAPI<T>(_ body: (ElectronNativeBrowserAPIv1, OpaquePointer) throws -> T) throws -> T {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS) != 0,
          api.acquire_viewports != nil, api.read_viewport_state != nil,
          api.read_viewport != nil, api.present_viewports != nil,
          api.focus_viewport != nil else { throw NativeBrowserClientError.missingCapability }
    return try body(api, host)
  }

  func allocateViewportCommandID(expecting snapshot: NativeBrowserSnapshot,
                                viewportOwner: UUID) throws -> UInt64 {
    guard snapshot.owner == identity, viewportOwner == identity else {
      throw NativeBrowserClientError.wrongClient
    }
    return try withViewportAPI { _, _ in try allocateCommandID() }
  }

  func validateSnapshotOwner(_ snapshot: NativeBrowserSnapshot) throws {
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
  }

  func viewportCommandOutcome(_ result: ElectronNativeBrowserCommandResultV1) -> NativeBrowserCommandOutcome {
    outcome(result)
  }

  public func creation(_ options: NativeBrowserCreateOptions,
                       after webContentsID: Int32? = nil,
                       expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserCreation {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    let bytes = try options.validatedBytes()
    if let webContentsID {
      guard webContentsID > 0, options.index == nil, options.nativeGroupID == nil,
            !options.pinned else {
        throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
      }
      guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_CREATE_AFTER) != 0,
            api.create_tab_after != nil else { throw NativeBrowserClientError.missingCapability }
    }
    return NativeBrowserCreation(owner: identity, commandID: try allocateCommandID(),
      afterWebContentsID: webContentsID,
      modelRevision: snapshot.modelRevision, layoutRevision: snapshot.layoutRevision,
      options: options, urlBytes: bytes)
  }

  public func execute(_ creation: NativeBrowserCreation) throws -> NativeBrowserCreationOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard creation.owner == identity else { throw NativeBrowserClientError.wrongClient }
    var result = ElectronNativeBrowserCreateResultV1()
    let status = try creation.withCommand { command in
      if let after = creation.afterWebContentsID {
        guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_CREATE_AFTER) != 0,
              let create = api.create_tab_after else { throw NativeBrowserClientError.missingCapability }
        var relative = ElectronNativeBrowserCreateAfterV1(create: command.pointee,
          after_web_contents_id: after, reserved: 0)
        return create(host, &relative, &result)
      }
      return api.create_tab!(host, command, &result)
    }
    guard status == result.command.status,
          (result.created_web_contents_id > 0) == (result.command.changed != 0),
          status != UInt32(ELECTRON_NATIVE_BROWSER_OK) || result.created_web_contents_id > 0 else {
      throw NativeBrowserClientError.invalidABI
    }
    return NativeBrowserCreationOutcome(command: outcome(result.command),
      createdWebContentsID: result.created_web_contents_id > 0 ? result.created_web_contents_id : nil)
  }

  public func duplication(_ webContentsID: Int32, active: Bool = true,
                          expecting snapshot: NativeBrowserSnapshot) throws -> NativeBrowserDuplication {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard webContentsID > 0 else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_DUPLICATE) != 0,
          api.duplicate_tab != nil else { throw NativeBrowserClientError.missingCapability }
    return .init(owner: identity, commandID: try allocateCommandID(),
      sourceWebContentsID: webContentsID, active: active,
      modelRevision: snapshot.modelRevision, layoutRevision: snapshot.layoutRevision)
  }

  public func execute(_ duplication: NativeBrowserDuplication) throws -> NativeBrowserCreationOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard duplication.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_DUPLICATE) != 0,
          let duplicate = api.duplicate_tab else { throw NativeBrowserClientError.missingCapability }
    var result = ElectronNativeBrowserCreateResultV1()
    let status = duplication.withCommand { duplicate(host, $0, &result) }
    guard status == result.command.status, result.reserved == 0,
          result.command.reserved == 0, result.command.changed <= 1, result.command.replayed <= 1,
          (result.created_web_contents_id > 0) == (result.command.changed != 0),
          status != UInt32(ELECTRON_NATIVE_BROWSER_OK) || result.created_web_contents_id > 0 else {
      throw NativeBrowserClientError.invalidABI
    }
    // Failure after a clone commits still returns its identity; never create a
    // replacement URL tab or automatically retry with a new command id.
    return .init(command: outcome(result.command),
      createdWebContentsID: result.created_web_contents_id > 0 ? result.created_web_contents_id : nil)
  }

  public func restoration(_ session: NativeBrowserRestorationSession,
                          options: NativeBrowserRestorationOptions = .init(),
                          expecting snapshot: NativeBrowserSnapshot) async throws -> NativeBrowserRestoration {
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard snapshot.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_RESTORE) != 0,
          let prepare = api.prepare_restore, let release = api.release_restore_plan,
          api.restore_window != nil, api.restore_result_view != nil,
          api.release_restore_result != nil else { throw NativeBrowserClientError.missingCapability }
    guard options.maxTabs <= UInt32(ELECTRON_NATIVE_BROWSER_MAX_RESTORE_TABS) else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED))
    }
    try Task.checkCancellation()
    let worker = Task.detached(priority: .userInitiated) {
      try NativeBrowserRestoreValue.prepare(session, using: prepare, release: release)
    }
    let plan = try await withTaskCancellationHandler(operation: { try await worker.value }, onCancel: { worker.cancel() })
    try Task.checkCancellation()
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    // Never restamp to a fresh state after this suspension. Engine fencing must
    // reject a plan prepared from a superseded product/window observation.
    return .init(owner: identity, commandID: try allocateCommandID(),
      modelRevision: snapshot.modelRevision, layoutRevision: snapshot.layoutRevision,
      plan: plan, sourceKeys: session.tabs.map(\.id), options: options)
  }

  public func execute(_ restoration: NativeBrowserRestoration) async throws -> NativeBrowserRestorationOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard restoration.owner == identity else { throw NativeBrowserClientError.wrongClient }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_RESTORE) != 0,
          let restore = api.restore_window, let view = api.restore_result_view,
          let release = api.release_restore_result else { throw NativeBrowserClientError.missingCapability }
    try Task.checkCancellation()
    var pointer: OpaquePointer?
    let status = restoration.withCommand { restore(host, $0, &pointer) }
    guard let pointer else { throw NativeBrowserClientError.invalidABI }
    let owned = NativeBrowserRestoreValue(pointer, release: release)
    let owner = identity, keys = restoration.sourceKeys
    // Past native entry a cancelled task or closed client must still receive
    // committed identities. This worker owns pure values and needs no host.
    return try await Task.detached(priority: .userInitiated) {
      try owned.decode(using: view, status: status, owner: owner, keys: keys)
    }.value
  }

  /// One native read, no IO or renderer query. Encoding/decoding and immutable
  /// value destruction are off-main. Cancellation may discard this read; no
  /// mutation receipt or command sequence is involved.
  public func readSessionCapture() async throws -> NativeBrowserSessionCapture {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_SESSION_CAPTURE) != 0,
          let copy = api.copy_session, let view = api.session_view,
          let release = api.release_session else { throw NativeBrowserClientError.missingCapability }
    try Task.checkCancellation()
    var pointer: OpaquePointer?
    let status = copy(host, &pointer)
    let owned = pointer.map { NativeBrowserRestoreValue($0, release: release) }
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
    guard let owned else { throw NativeBrowserClientError.invalidABI }
    let owner = identity
    let worker = Task.detached(priority: .userInitiated) { try owned.decodeSession(using: view, owner: owner) }
    let result = try await withTaskCancellationHandler(operation: { try await worker.value }, onCancel: { worker.cancel() })
    try Task.checkCancellation()
    guard self.host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    return result
  }

  /// Capture is UI-thread confined; text decoding/validation is off-actor. The
  /// returned snapshot may be older than subsequent observations: compare its
  /// revisions before presenting it. This method never installs tab state.
  public func readCatalog() async throws -> NativeBrowserCatalog {
    try Task.checkCancellation()
    let wire = try captureCatalog()
    let worker = Task.detached(priority: .userInitiated) { try wire.decode() }
    let result = try await withTaskCancellationHandler(operation: { try await worker.value },
                                                       onCancel: { worker.cancel() })
    try Task.checkCancellation()
    guard self.host != nil else { throw NativeBrowserClientError.closed }
    return result
  }

  private func captureCatalog() throws -> NativeBrowserCatalogWire {
    guard let host else { throw NativeBrowserClientError.closed }
    let wire: NativeBrowserCatalogWire
    do {
      var catalog: OpaquePointer?
      let status = api.copy_catalog!(host, &catalog)
      guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
      guard let catalog else { throw NativeBrowserClientError.invalidABI }
      defer { api.release_catalog!(catalog) }
      guard let view = api.catalog_view!(catalog) else { throw NativeBrowserClientError.invalidABI }
      wire = try NativeBrowserCatalogWire(view: view.pointee, owner: identity)
    }
    return wire
  }

  /// Read exact native history without loading/thawing the tab. Subsequent
  /// navigation invalidates the existing window observation; no polling or
  /// shell-renderer subscription is installed by this client.
  public func readNavigation(for webContentsID: Int32) async throws -> NativeBrowserNavigation {
    try Task.checkCancellation()
    let wire = try captureNavigation(for: webContentsID)
    let worker = Task.detached(priority: .userInitiated) { try wire.decode() }
    let result = try await withTaskCancellationHandler(operation: { try await worker.value },
                                                       onCancel: { worker.cancel() })
    try Task.checkCancellation()
    guard self.host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    return result
  }

  private func captureNavigation(for webContentsID: Int32) throws -> NativeBrowserNavigationWire {
    guard webContentsID > 0 else {
      throw NativeBrowserFailure(UInt32(ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT))
    }
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_STATE) != 0,
          api.copy_navigation != nil, api.navigation_view != nil,
          api.release_navigation != nil else { throw NativeBrowserClientError.missingCapability }
    let wire: NativeBrowserNavigationWire
    do {
      var navigation: OpaquePointer?
      let status = api.copy_navigation!(host, webContentsID, &navigation)
      guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
      guard let navigation else { throw NativeBrowserClientError.invalidABI }
      defer { api.release_navigation!(navigation) }
      guard let view = api.navigation_view!(navigation) else { throw NativeBrowserClientError.invalidABI }
      wire = try NativeBrowserNavigationWire(view: view.pointee, owner: identity, requestedID: webContentsID)
    }
    return wire
  }

  /// Capture catalog and active navigation on one browser UI stack, before any
  /// worker suspension. A window owner must not pair separately awaited values
  /// from different selected tabs or presentation revisions.
  public func readWindowObservation() async throws -> NativeBrowserWindowObservation {
    try Task.checkCancellation()
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    let catalog = try captureCatalog()
    let layout = try captureLayout()
    let activeID = catalog.snapshot.activeWebContentsID
    let navigation = activeID > 0 ? try captureNavigation(for: activeID) : nil
    guard layout.snapshot == catalog.snapshot,
          navigation == nil || navigation?.snapshot == catalog.snapshot else {
      throw NativeBrowserClientError.observationInvalidated
    }
    let worker = Task.detached(priority: .userInitiated) {
      try NativeBrowserWindowObservation(catalog: catalog.decode(), activeNavigation: navigation?.decode(), layout: layout.decode())
    }
    let result = try await withTaskCancellationHandler(operation: { try await worker.value },
                                                       onCancel: { worker.cancel() })
    try Task.checkCancellation()
    guard self.host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    return result
  }

  public func execute(_ activation: NativeBrowserActivation) throws -> NativeBrowserCommandOutcome {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard activation.owner == identity else { throw NativeBrowserClientError.wrongClient }
    var command = activation.command
    var result = ElectronNativeBrowserCommandResultV1()
    let status = api.activate!(host, &command, &result)
    guard status == result.status else { throw NativeBrowserClientError.invalidABI }
    return outcome(result)
  }

  public func readLayout() async throws -> NativeBrowserLayout {
    try Task.checkCancellation()
    let wire = try captureLayout()
    let worker = Task.detached(priority: .userInitiated) { try wire.decode() }
    let result = try await withTaskCancellationHandler(operation: { try await worker.value },
                                                       onCancel: { worker.cancel() })
    try Task.checkCancellation()
    guard host != nil, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    return result
  }

  private func captureLayout() throws -> NativeBrowserLayoutWire {
    guard let host, shutdownTask == nil else { throw NativeBrowserClientError.closed }
    guard api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_LAYOUT) != 0,
          let copy = api.copy_layout, let view = api.layout_view, let release = api.release_layout else {
      throw NativeBrowserClientError.missingCapability
    }
    var layout: OpaquePointer?
    let status = copy(host, &layout)
    guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
    guard let layout else { throw NativeBrowserClientError.invalidABI }
    defer { release(layout) }
    guard let value = view(layout) else { throw NativeBrowserClientError.invalidABI }
    return try NativeBrowserLayoutWire(view: value.pointee, owner: identity)
  }

  private func outcome(_ result: ElectronNativeBrowserCommandResultV1) -> NativeBrowserCommandOutcome {
    let status = result.status
    let validState = status == UInt32(ELECTRON_NATIVE_BROWSER_OK) || status == UInt32(ELECTRON_NATIVE_BROWSER_STALE_REVISION)
    return NativeBrowserCommandOutcome(status: status, changed: result.changed != 0,
                                         replayed: result.replayed != 0,
                                         snapshot: validState ? NativeBrowserSnapshot(result.state, owner: identity) : nil)
  }

  fileprivate func receive(status: UInt32, state: ElectronNativeBrowserStateV1?, presentationRevision: UInt64) {
    guard host != nil else { return }
    if status == UInt32(ELECTRON_NATIVE_BROWSER_OK), let state {
      onObservation?(.success(NativeBrowserSnapshot(state, owner: identity,
                                                    presentationRevision: presentationRevision)))
    } else {
      onObservation?(.failure(NativeBrowserFailure(status)))
    }
  }
}
