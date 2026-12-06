import AppKit

/// Phone approval on this Mac (the Mac as a second approver, so a lost
/// iPhone doesn't lock the owner out): this Mac's key, the changes waiting
/// for an approver, and the calls to the AgentOS on this Mac.
///
/// Native only. The page in the AgentOS window has no way in: no script
/// handler, no message, no command channel word reaches this. Signing starts
/// only from the Approve button of the Phone approval window (a Click from
/// Clicks.fromApproval), on bytes rebuilt here and found equal to the
/// server's, and the Secure Enclave asks for presence every time.
///
/// Reads run while the window is open (every 3 s) and, with a key on this
/// Mac, once a minute for the menu item's count. Nothing runs in the
/// background beyond that.
@MainActor
final class ApprovalCenter {
  enum ServerState: Equatable {
    case unknown
    case added(name: String)
    /// The key isn't in the server's list (never added, or another server)
    case notAdded
    case removed
    /// Labs' phoneApproval is off on the server
    case off
  }

  /// What one read found; nil fields weren't read this time
  struct Read {
    var state: ServerState?
    var changes: [PreparedApproval]?
    var refused: [String]?
    var problem: String?
  }

  struct Failure: LocalizedError {
    let text: String
    var errorDescription: String? { text }
  }

  private(set) var key: OwnerKeyInfo?
  private(set) var serverState: ServerState = .unknown
  private(set) var changes: [PreparedApproval] = []
  /// Waiting changes that didn't check out: only Deny is offered
  private(set) var refused: [String] = []
  private(set) var busy = false
  /// What went wrong with the last button, in plain words
  private(set) var problem: String?
  /// What went wrong with the last read
  private(set) var readProblem: String?
  /// A note after something worked
  private(set) var note: String?
  /// Waiting changes this Mac could answer, for the menu item
  private(set) var waitingCount = 0
  /// Ask first is on, so adding this Mac waits for a key already added:
  /// the request to repeat (same bytes) once it is approved
  private var enrolWaiting: (body: Data, id: String)?
  private var loading = false
  private var lightTimer: Timer?
  /// The window is open: it polls, so the light check stays quiet
  var windowOpen = false
  var onChange: (() -> Void)?
  private let queue = DispatchQueue(label: "agentos.approval.work")

  init() {
    key = OwnerKey.load()
  }

  private func changed() { onChange?() }

  // MARK: Reading

  /// Once a minute, and only with a key on this Mac: what waits, for the
  /// menu item's count
  func startLightCheck() {
    lightTimer?.invalidate()
    let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.lightCheck() }
    }
    t.tolerance = 10
    RunLoop.main.add(t, forMode: .common)
    lightTimer = t
  }

  private func lightCheck() {
    guard key != nil, !windowOpen else { return }
    refresh(light: true)
  }

  /// Reads the keys (unless `light`) and what waits, off the main thread
  func refresh(light: Bool = false) {
    guard !loading else { return }
    loading = true
    let key = self.key
    let known = serverState
    let lightNow = light && known != .unknown
    queue.async { [weak self] in
      let read = ApprovalCenter.read(key: key, light: lightNow, known: known)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self else { return }
          self.loading = false
          // The key changed while reading: the next read tells
          guard self.key == key else { return }
          if let state = read.state { self.serverState = state }
          if let changes = read.changes { self.changes = changes }
          if let refused = read.refused { self.refused = refused }
          self.readProblem = read.problem
          self.waitingCount = self.key == nil ? 0 : self.changes.filter(\.pending).count + self.refused.count
          self.changed()
        }
      }
    }
  }

  nonisolated static func read(key: OwnerKeyInfo?, light: Bool, known: ServerState) -> Read {
    var out = Read()
    var state = known
    if !light {
      let reply = Backend.approvalRead("/api/approvals/keys")
      switch reply.status {
      case 404:
        state = .off
      case 200:
        guard let list = try? JSONDecoder().decode(ApprovalKeyList.self, from: reply.data) else {
          out.problem = Strings.errorCode(reply.status)
          return out
        }
        if let key, let mine = list.keys.first(where: { $0.id == key.keyId }) {
          state = mine.revokedAt == nil ? .added(name: ApprovalText.visible(mine.deviceName)) : .removed
        } else {
          state = .notAdded
        }
      default:
        out.problem = ApprovalAnswers.message(status: reply.status, reply.object)
        return out
      }
      out.state = state
    }
    guard key != nil, case .added = state else {
      out.changes = []
      out.refused = []
      return out
    }
    let reply = Backend.approvalRead("/api/approvals/challenges")
    if reply.status == 404 {
      out.state = .off
      out.changes = []
      out.refused = []
      return out
    }
    guard reply.status == 200,
      let list = try? JSONDecoder().decode(ApprovalChallengeList.self, from: reply.data)
    else {
      out.problem = ApprovalAnswers.message(status: reply.status, reply.object)
      return out
    }
    var good: [PreparedApproval] = []
    var bad: [String] = []
    for view in list.challenges {
      if let checked = try? PreparedApproval.check(view) { good.append(checked) } else { bad.append(view.id) }
    }
    out.changes = good
    out.refused = bad.filter(Canonical.isChallengeId)
    return out
  }

  /// One challenge, read again and checked
  nonisolated static func fetchOne(_ id: String) throws -> PreparedApproval {
    guard Canonical.isChallengeId(id) else { throw Failure(text: Strings.approvalMismatch) }
    let reply = Backend.approvalRead("/api/approvals/challenges/\(id)")
    if reply.status == 404 { throw Failure(text: Strings.approvalGone) }
    guard reply.status == 200 else { throw Failure(text: ApprovalAnswers.message(status: reply.status, reply.object)) }
    guard let view = try? JSONDecoder().decode(ApprovalChallengeView.self, from: reply.data), view.id == id,
      let checked = try? PreparedApproval.check(view)
    else { throw Failure(text: Strings.approvalMismatch) }
    return checked
  }

  // MARK: Buttons

  /// Makes the key (Secure Enclave) and adds it to the AgentOS on this Mac
  func add(deviceName: String, click: Click) {
    guard !busy else { return }
    busy = true
    problem = nil
    note = nil
    changed()
    // Removed on the server: that key can't come back, so a new one
    let reuse = serverState == .removed ? nil : key
    if reuse == nil { enrolWaiting = nil }
    let waiting = enrolWaiting
    queue.async { [weak self] in
      var made: OwnerKeyInfo?
      var reply: Backend.ApprovalReply?
      var body = Data()
      var failure: String?
      do {
        let info = try reuse ?? OwnerKey.create()
        made = info
        body = waiting?.body ?? ApprovalBodies.enrol(publicKey: info.publicKey, deviceName: deviceName, test: info.test)
        reply = Backend.approvalSend("/api/approvals/keys", body: body, approval: waiting?.id, click: click)
      } catch {
        failure = error.localizedDescription
      }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self else { return }
          self.busy = false
          if let made { self.key = made }
          if let failure {
            self.problem = failure
          } else if let reply {
            self.enrolled(reply, body: body, waiting: waiting)
          }
          self.refresh()
        }
      }
    }
  }

  private func enrolled(_ reply: Backend.ApprovalReply, body: Data, waiting: (body: Data, id: String)?) {
    let answer = reply.object
    switch reply.status {
    case 200, 201:
      enrolWaiting = nil
      note = Strings.approvalAddedNote
    case 409:
      enrolWaiting = nil
      note = Strings.approvalAlreadyAdded
    case 428:
      if let id = answer["id"] as? String, Canonical.isChallengeId(id) {
        enrolWaiting = (body, id)
        problem = Strings.approvalNeedsOther(answer["words"] as? [String] ?? [])
      } else {
        enrolWaiting = nil
        problem = ApprovalAnswers.message(status: reply.status, answer)
      }
    default:
      // Not approved yet: the same request can still be repeated
      let notYet = waiting != nil && answer["error"] as? String == "approval_invalid"
        && answer["reason"] as? String == "not_approved"
      if !notYet { enrolWaiting = nil }
      problem = ApprovalAnswers.message(status: reply.status, answer)
    }
  }

  /// Signs the change after presence and sends the signature. Only the
  /// Approve button calls this
  func approve(_ item: PreparedApproval, click: Click) {
    guard !busy else { return }
    guard let key else {
      problem = Strings.approvalNoKey
      changed()
      return
    }
    busy = true
    problem = nil
    note = nil
    changed()
    queue.async { [weak self] in
      var failure: String?
      do {
        // Read again: what is signed is exactly what was shown
        let fresh = try ApprovalCenter.fetchOne(item.id)
        guard fresh.bytes == item.bytes else { throw Failure(text: Strings.approvalMismatch) }
        guard fresh.pending else { throw Failure(text: Strings.approvalAlreadyAnswered) }
        let signature = try OwnerKey.sign(fresh.bytes, reason: fresh.reason, expected: key)
        let reply = Backend.approvalSend(
          "/api/approvals/challenges/\(fresh.id)/sign", body: ApprovalBodies.sign(keyId: key.keyId, signature: signature),
          click: click)
        guard reply.status == 200 else {
          throw Failure(text: ApprovalAnswers.signFailure(status: reply.status, reply.object))
        }
      } catch {
        failure = error.localizedDescription
      }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self else { return }
          self.busy = false
          if let failure { self.problem = failure } else { self.note = Strings.approvalApprovedNote }
          self.refresh()
        }
      }
    }
  }

  /// Cancels a waiting change: the owner's ordinary proof is enough
  func deny(id: String, click: Click) {
    guard Canonical.isChallengeId(id), !busy else { return }
    busy = true
    problem = nil
    note = nil
    changed()
    queue.async { [weak self] in
      let reply = Backend.approvalSend("/api/approvals/challenges/\(id)/deny", body: nil, click: click)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self else { return }
          self.busy = false
          if reply.status == 200 {
            self.note = Strings.approvalDeniedNote
          } else {
            self.problem = ApprovalAnswers.message(status: reply.status, reply.object)
          }
          self.refresh()
        }
      }
    }
  }

  /// Deletes the key from this Mac only (AgentOS keeps listing it)
  func removeFromThisMac() {
    guard !busy else { return }
    busy = true
    changed()
    queue.async { [weak self] in
      OwnerKey.delete()
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self else { return }
          self.busy = false
          self.key = nil
          self.changes = []
          self.refused = []
          self.serverState = .unknown
          self.enrolWaiting = nil
          self.waitingCount = 0
          self.problem = nil
          self.note = Strings.approvalRemovedNote
          self.refresh()
        }
      }
    }
  }

  /// For the state dump: counts only, nothing that could be signed
  var dump: [String: Any] {
    [
      "key": key.map { ["id": $0.keyId, "test": $0.test] as [String: Any] } ?? NSNull(),
      "server": "\(serverState)",
      "waiting": waitingCount,
      "refused": refused.count,
      "window": windowOpen,
    ]
  }
}

/// A view whose origin is its top left, for the scrolling content
private final class FlippedView: NSView {
  override var isFlipped: Bool { true }
}

/// The Phone approval window: Add this Mac, what waits (the change in the
/// app's own words, the two words, who asked, time left, Approve and
/// Deny), and Remove from this Mac
@MainActor
final class ApprovalWindow: NSObject, NSWindowDelegate {
  /// The window while it is open. Clicks.fromApproval takes presses only from it
  static private(set) var shown: NSWindow?

  static let width: CGFloat = 480

  let window: NSWindow
  private let center: ApprovalCenter
  var onClosed: (() -> Void)?

  private let stack = NSStackView()
  private let keyLine = NSTextField(wrappingLabelWithString: "")
  private let testLine = NSTextField(wrappingLabelWithString: "")
  private let presenceLine = NSTextField(wrappingLabelWithString: "")
  private let nameField = NSTextField(string: "")
  private let nameRow = NSStackView()
  private let addButton = NSButton(title: Strings.approvalAdd, target: nil, action: nil)
  private let removeButton = NSButton(title: Strings.approvalRemove, target: nil, action: nil)
  private let waitingHeading = NSTextField(labelWithString: Strings.approvalWaitingHeading)
  private let list = NSStackView()
  private let statusLine = NSTextField(wrappingLabelWithString: "")
  /// The rows as drawn (ids, status, bytes), so a poll that changes
  /// nothing doesn't rebuild the buttons under the pointer
  private var drawn: String?
  private var timeLabels: [String: (NSTextField, Date)] = [:]
  private var buttons: [NSButton] = []
  private var ticker: Timer?
  private var ticks = 0

  init(center: ApprovalCenter) {
    self.center = center
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 560),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    window.title = Strings.phoneApprovalTitle
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.minSize = NSSize(width: Self.width, height: 320)
    window.delegate = self
    build()
  }

  var isShown: Bool { window.isVisible }

  // MARK: Building

  private func build() {
    let inner = Self.width - 40
    func heading(_ text: String) -> NSTextField {
      let label = NSTextField(labelWithString: text)
      label.font = NSFont.systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
      return label
    }
    for label in [keyLine, testLine, presenceLine, statusLine] {
      label.preferredMaxLayoutWidth = inner
      label.isSelectable = false
    }
    for label in [testLine, presenceLine] {
      label.font = NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)
      label.textColor = .secondaryLabelColor
    }
    waitingHeading.font = NSFont.systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)

    nameField.stringValue = Host.current().localizedName ?? "Mac"
    nameField.placeholderString = "Mac"
    nameField.widthAnchor.constraint(equalToConstant: 260).isActive = true
    nameRow.addArrangedSubview(NSTextField(labelWithString: Strings.approvalNameLabel))
    nameRow.addArrangedSubview(nameField)
    nameRow.orientation = .horizontal
    nameRow.spacing = 8

    for (button, selector) in [(addButton, #selector(addPressed(_:))), (removeButton, #selector(removePressed(_:)))] {
      button.target = self
      button.action = selector
      button.bezelStyle = .rounded
    }
    let keyButtons = NSStackView(views: [addButton, removeButton])
    keyButtons.orientation = .horizontal
    keyButtons.spacing = 8

    list.orientation = .vertical
    list.alignment = .leading
    list.spacing = 10

    let line = NSBox()
    line.boxType = .separator

    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 8
    stack.edgeInsets = NSEdgeInsets(top: 16, left: 20, bottom: 16, right: 20)
    stack.translatesAutoresizingMaskIntoConstraints = false
    for view in [
      heading(Strings.approvalThisMac), keyLine, testLine, presenceLine, nameRow, keyButtons, line, waitingHeading,
      list, statusLine,
    ] as [NSView] {
      stack.addArrangedSubview(view)
    }
    stack.setCustomSpacing(16, after: keyButtons)
    stack.setCustomSpacing(16, after: line)
    line.widthAnchor.constraint(equalToConstant: inner).isActive = true

    let document = FlippedView()
    document.translatesAutoresizingMaskIntoConstraints = false
    document.addSubview(stack)
    let scroll = NSScrollView()
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    scroll.documentView = document
    window.contentView = scroll
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: document.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: document.trailingAnchor),
      stack.topAnchor.constraint(equalTo: document.topAnchor),
      stack.bottomAnchor.constraint(equalTo: document.bottomAnchor),
      document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
      document.trailingAnchor.constraint(equalTo: scroll.contentView.trailingAnchor),
      document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
    ])
  }

  /// One waiting change, from the app's own template
  private func row(_ item: PreparedApproval) -> NSView {
    let inner = Self.width - 40 - 24
    var views: [NSView] = []
    let what = NSTextField(wrappingLabelWithString: item.description ?? Strings.approvalUnknownKind)
    what.font = NSFont.systemFont(ofSize: 14, weight: .semibold)
    what.preferredMaxLayoutWidth = inner
    views.append(what)
    if item.description == nil {
      for param in item.params {
        let line = NSTextField(wrappingLabelWithString: "\(param.name): \(param.value)")
        line.font = NSFont.monospacedSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
        line.preferredMaxLayoutWidth = inner
        views.append(line)
      }
    }
    if item.words.count == 2 {
      let words = NSTextField(labelWithString: "\(item.words[0]) \(item.words[1])")
      words.font = NSFont.systemFont(ofSize: 20, weight: .bold)
      views.append(words)
      views.append(Self.small(Strings.approvalCheckWords, width: inner))
    }
    let left = Self.small(ApprovalAnswers.timeLeft(until: item.expiresAt), width: inner)
    let who = Self.small(Strings.approvalAskedFrom(item.asker), width: inner)
    views.append(who)
    if item.pending {
      timeLabels[item.id] = (left, item.expiresAt)
      views.append(left)
    } else {
      views.append(Self.small(Strings.approvalApproved, width: inner))
    }
    if !item.serverSummary.isEmpty {
      views.append(Self.small(Strings.approvalServerSays(item.serverSummary), width: inner))
    }
    var actions: [NSView] = []
    if item.pending {
      actions.append(button(Strings.approvalApprove, id: item.id, action: #selector(approvePressed(_:))))
    }
    actions.append(button(Strings.approvalDeny, id: item.id, action: #selector(denyPressed(_:))))
    let bar = NSStackView(views: actions)
    bar.orientation = .horizontal
    bar.spacing = 8
    views.append(bar)
    return card(views)
  }

  /// A change that didn't check out: Deny only
  private func refusedRow(_ id: String) -> NSView {
    let inner = Self.width - 40 - 24
    let text = NSTextField(wrappingLabelWithString: Strings.approvalMismatchRow)
    text.preferredMaxLayoutWidth = inner
    text.textColor = .systemRed
    let bar = NSStackView(views: [button(Strings.approvalDeny, id: id, action: #selector(denyPressed(_:)))])
    bar.orientation = .horizontal
    return card([text, bar])
  }

  private func card(_ views: [NSView]) -> NSView {
    let inside = NSStackView(views: views)
    inside.orientation = .vertical
    inside.alignment = .leading
    inside.spacing = 4
    inside.edgeInsets = NSEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
    let box = NSBox()
    box.boxType = .custom
    box.cornerRadius = 8
    box.borderWidth = 1
    box.borderColor = .separatorColor
    box.fillColor = .controlBackgroundColor
    box.contentViewMargins = .zero
    box.titlePosition = .noTitle
    box.contentView = inside
    box.widthAnchor.constraint(equalToConstant: Self.width - 40).isActive = true
    return box
  }

  private func button(_ title: String, id: String, action: Selector) -> NSButton {
    let made = NSButton(title: title, target: self, action: action)
    made.bezelStyle = .rounded
    made.identifier = NSUserInterfaceItemIdentifier(id)
    buttons.append(made)
    return made
  }

  private static func small(_ text: String, width: CGFloat) -> NSTextField {
    let label = NSTextField(wrappingLabelWithString: text)
    label.font = NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)
    label.textColor = .secondaryLabelColor
    label.preferredMaxLayoutWidth = width
    return label
  }

  // MARK: Showing

  func show() {
    Self.shown = window
    center.windowOpen = true
    render()
    if !window.isVisible { window.center() }
    if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
    window.makeKeyAndOrderFront(nil)
    center.refresh()
    startTicker()
  }

  /// Every second the time left; every 3 s a read of what waits
  private func startTicker() {
    ticker?.invalidate()
    let t = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    t.tolerance = 0.2
    RunLoop.main.add(t, forMode: .common)
    ticker = t
  }

  private func tick() {
    guard window.isVisible else { return }
    ticks += 1
    for (label, until) in timeLabels.values { label.stringValue = ApprovalAnswers.timeLeft(until: until) }
    if ticks % 3 == 0 { center.refresh() }
  }

  func windowWillClose(_ notification: Notification) {
    ticker?.invalidate()
    ticker = nil
    center.windowOpen = false
    if Self.shown === window { Self.shown = nil }
    onClosed?()
  }

  /// Draws what the center knows; the rows only when they changed
  func render() {
    let key = center.key
    let state = center.serverState
    let off = state == .off
    switch (key, state) {
    case (_, .off):
      keyLine.stringValue = Strings.approvalOff
    case (nil, _):
      keyLine.stringValue = Strings.approvalNotAdded
    case (let key?, .added(let name)):
      keyLine.stringValue = Strings.approvalAdded(name, key.shortId)
    case (let key?, .notAdded):
      keyLine.stringValue = Strings.approvalNotOnServer(key.shortId)
    case (_, .removed):
      keyLine.stringValue = Strings.approvalRemovedOnServer
    case (_, .unknown):
      keyLine.stringValue = ""
    }
    keyLine.isHidden = keyLine.stringValue.isEmpty
    let test = key?.test ?? OwnerKey.testMode
    testLine.stringValue = Strings.approvalTestKey
    testLine.isHidden = !test
    presenceLine.stringValue = Strings.approvalPresence
    presenceLine.isHidden = test || off

    let added: Bool
    if case .added = state { added = true } else { added = false }
    let canAdd = !off && (key == nil || state == .notAdded || state == .removed)
    nameRow.isHidden = !canAdd
    addButton.isHidden = !canAdd
    removeButton.isHidden = key == nil
    waitingHeading.isHidden = !(key != nil && added)
    list.isHidden = waitingHeading.isHidden

    let rows = center.changes.map { "\($0.id):\($0.status):\($0.bytes.hashValue)" } + center.refused.map { "x:" + $0 }
    let signature = (list.isHidden ? "hidden|" : "") + rows.joined(separator: ",")
    if signature != drawn {
      drawn = signature
      for old in list.arrangedSubviews {
        list.removeArrangedSubview(old)
        old.removeFromSuperview()
      }
      timeLabels = [:]
      buttons = []
      if !list.isHidden {
        if center.changes.isEmpty && center.refused.isEmpty {
          list.addArrangedSubview(Self.small(Strings.approvalNothingWaiting, width: Self.width - 40))
        }
        for item in center.changes { list.addArrangedSubview(row(item)) }
        for id in center.refused { list.addArrangedSubview(refusedRow(id)) }
      }
    }

    let busy = center.busy
    for control in [addButton, removeButton] + buttons { control.isEnabled = !busy }
    nameField.isEnabled = !busy
    if let problem = center.problem ?? center.readProblem {
      statusLine.stringValue = problem
      statusLine.textColor = .systemRed
    } else {
      statusLine.stringValue = center.note ?? ""
      statusLine.textColor = .secondaryLabelColor
    }
    statusLine.isHidden = statusLine.stringValue.isEmpty
  }

  // MARK: Buttons

  @objc private func addPressed(_ sender: NSButton) {
    guard let click = Clicks.fromApproval(sender, window: window) else { return }
    center.add(deviceName: nameField.stringValue, click: click)
  }

  @objc private func approvePressed(_ sender: NSButton) {
    guard let click = Clicks.fromApproval(sender, window: window),
      let id = sender.identifier?.rawValue, let item = center.changes.first(where: { $0.id == id }), item.pending
    else { return }
    center.approve(item, click: click)
  }

  @objc private func denyPressed(_ sender: NSButton) {
    guard let click = Clicks.fromApproval(sender, window: window), let id = sender.identifier?.rawValue else {
      return
    }
    center.deny(id: id, click: click)
  }

  @objc private func removePressed(_ sender: NSButton) {
    guard Clicks.fromApproval(sender, window: window) != nil else { return }
    let alert = NSAlert()
    alert.messageText = Strings.approvalRemoveTitle
    alert.informativeText = Strings.approvalRemoveBody
    alert.alertStyle = .warning
    alert.addButton(withTitle: Strings.approvalRemove).hasDestructiveAction = true
    alert.addButton(withTitle: Strings.cancel)
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn else { return }
      MainActor.assumeIsolated { self?.center.removeFromThisMac() }
    }
  }
}
