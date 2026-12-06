import Foundation
import Observation
import UIKit
import WebKit

/// One challenge checked and ready to show: the bytes rebuilt here from
/// its fields matched the server's, the words come from those bytes, and
/// the description from the app's own template
struct PreparedApproval: Identifiable, Hashable {
    struct Param: Identifiable {
        let name: String
        let value: String
        var id: String { name }
    }

    let id: String
    let kind: String
    /// The app's template filled in; nil: a kind this app doesn't know
    let description: String?
    let params: [Param]
    /// The server's own words, shown small and labelled as the server's
    let serverSummary: String
    let words: [String]
    /// Who asked (signed)
    let asker: String
    let expiresAt: Date
    let status: String
    /// The exact bytes signed
    let bytes: Data

    var pending: Bool { status == "pending" }

    static func == (a: PreparedApproval, b: PreparedApproval) -> Bool {
        a.id == b.id && a.bytes == b.bytes && a.status == b.status
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(id)
        hasher.combine(bytes)
        hasher.combine(status)
    }

    /// Refuses a challenge whose bytes this app wouldn't write the same way
    static func check(_ view: ApprovalChallengeView) throws -> PreparedApproval {
        let c = view.challenge
        guard Canonical.isChallengeId(view.id), c.id == view.id else { throw ApprovalError.mismatch }
        guard let sent = Data(base64Encoded: view.bytes), let rebuilt = try? Canonical.bytes(c), sent == rebuilt else {
            throw ApprovalError.mismatch
        }
        return PreparedApproval(
            id: c.id,
            kind: c.kind,
            description: ApprovalText.render(kind: c.kind, params: c.params),
            params: ApprovalText.rows(c.params).map { Param(name: $0.name, value: $0.value) },
            serverSummary: ApprovalText.visible(view.summary),
            words: Canonical.words(rebuilt),
            asker: ApprovalText.visible(c.asker.deviceLabel),
            expiresAt: Date(timeIntervalSince1970: TimeInterval(c.expiresAt) / 1000),
            status: view.status,
            bytes: rebuilt
        )
    }
}

enum ApprovalError: LocalizedError {
    /// The page isn't on the server (still loading, or a sign-in page elsewhere)
    case noPage
    case mismatch
    case server(String)

    var errorDescription: String? {
        switch self {
        case .noPage: return "AgentOS's page isn't open yet. Wait for it to load (and sign in), then try again."
        case .mismatch: return "This change doesn't check out: what the server asks this iPhone to sign isn't what it describes. Nothing was signed."
        case .server(let text): return text
        }
    }
}

/// "Approve on your iPhone": this iPhone's key, the changes waiting for it,
/// and the calls to the server. Calls go through the page's own fetch, in
/// a separate script world the page can't reach, so they carry the page's
/// sign-in and proof cookies and its origin, and the page can't see or
/// change them. Nothing the page does can make the app sign: signing starts
/// only from the Approve button, and Face ID asks every time.
@Observable
@MainActor
final class PhoneApproval {
    enum ServerState: Equatable {
        case unknown
        case added(name: String)
        /// The key isn't in the server's list (another server, or never added)
        case notAdded
        case removed
        /// Labs' phoneApproval is off on the server
        case off
    }

    /// The Phone approval sheet
    var showing = false
    /// The Approve page for one change, inside the sheet
    var opened: PreparedApproval?
    private(set) var key: OwnerKeyInfo?
    private(set) var serverState: ServerState = .unknown
    private(set) var changes: [PreparedApproval] = []
    /// Waiting changes that didn't check out: only Deny is offered
    private(set) var refused: [String] = []
    private(set) var loading = false
    var busy = false
    /// What went wrong last, in plain words (OSStatus and all for the key)
    var problem: String?
    /// A note after something worked
    var note: String?
    /// Phone approval is on, so adding a second iPhone needs the first:
    /// the request to repeat once it is approved
    private(set) var enrolWaiting: (body: String, id: String, words: [String])?

    @ObservationIgnored weak var model: AppModel?
    /// A challenge to open once the page has loaded and the app is unlocked
    @ObservationIgnored private var pendingOpen: String?
    @ObservationIgnored private var wantsCheck = false

    init() {
        key = OwnerKey.load()
    }

    // MARK: - Opening

    /// The sheet from the More menu or Server settings
    func present() {
        guard let model else { return }
        if model.showingServer {
            // One sheet at a time: Server's goes first
            model.showingServer = false
            Task {
                try? await Task.sleep(for: .milliseconds(600))
                self.showing = true
            }
        } else {
            showing = true
        }
    }

    /// agentos://approve?id=<id> or a tapped notification: the Approve page
    /// for that change. Only from the system, never from the page
    func open(id: String) {
        guard Canonical.isChallengeId(id) else { return }
        pendingOpen = id
        flush()
    }

    /// The app came to the front: changes waiting open the sheet by themselves
    func becameActive() {
        guard key != nil else { return }
        wantsCheck = true
        flush()
    }

    /// The page finished loading: its cookies can be used
    func pageLoaded() {
        flush()
    }

    /// Unlocked (Face ID in front of the app): what waited can show
    func unlocked() {
        flush()
    }

    /// Locked: nothing of this shows over the lock
    func locked() {
        showing = false
        opened = nil
    }

    private var ready: Bool {
        guard let model, let web = model.webView, !web.isLoading, !model.lock.locked else { return false }
        return Self.sameOrigin(web.url, model.server)
    }

    private func flush() {
        guard ready else { return }
        if let id = pendingOpen {
            pendingOpen = nil
            wantsCheck = false
            Task { await openChallenge(id) }
        } else if wantsCheck {
            wantsCheck = false
            Task {
                await refresh()
                if changes.contains(where: \.pending), !showing { present() }
            }
        }
    }

    private func openChallenge(_ id: String) async {
        present()
        do {
            opened = try await fetchOne(id)
            problem = nil
        } catch {
            problem = error.localizedDescription
        }
        await refresh()
    }

    // MARK: - The key

    /// Makes the key (Secure Enclave) and adds it on the server
    func add(deviceName: String) async {
        guard !busy else { return }
        busy = true
        problem = nil
        note = nil
        defer { busy = false }
        let info: OwnerKeyInfo
        // Removed on the server: that key can't come back, so a new one
        if let key, serverState != .removed {
            info = key
        } else {
            enrolWaiting = nil
            do {
                info = try await Task.detached(priority: .userInitiated) { try OwnerKey.create() }.value
                key = info
            } catch {
                problem = error.localizedDescription
                return
            }
        }
        var fields: [String: Any] = [
            "publicKey": info.publicKeyBase64,
            "deviceName": deviceName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "iPhone" : deviceName,
        ]
        if info.test { fields["test"] = true }
        // Repeating the request phone approval held: the same bytes, with its id
        let waiting = enrolWaiting
        let body: String
        if let waiting {
            body = waiting.body
        } else {
            guard let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
                  let text = String(data: data, encoding: .utf8) else { return }
            body = text
        }
        do {
            let response = try await call("POST", "/api/approvals/keys", body: body, approval: waiting?.id)
            enrolWaiting = nil
            switch response.status {
            case 200, 201, 409:
                note = response.status == 409 ? "This iPhone was already added." : "This iPhone can now approve owner changes."
                Haptics.play("success")
            case 428:
                let answer = response.object
                if let id = answer["id"] as? String, Canonical.isChallengeId(id) {
                    let words = answer["words"] as? [String] ?? []
                    enrolWaiting = (body, id, words)
                    problem = "Phone approval is on, so an iPhone already added must approve this one first"
                        + (words.count == 2 ? " (\(words[0]) \(words[1]))" : "")
                        + ". Approve it there, then tap Add this iPhone again."
                } else {
                    problem = response.message
                }
            default:
                problem = response.message
            }
        } catch {
            problem = error.localizedDescription
        }
        await refreshKeys()
    }

    /// Deletes the key from this iPhone only
    func removeKey() async {
        await Task.detached { OwnerKey.delete() }.value
        key = nil
        changes = []
        refused = []
        serverState = .unknown
        enrolWaiting = nil
        problem = nil
        note = "Removed from this iPhone. Remove it on the server too: Settings, Phone approval in AgentOS."
    }

    // MARK: - Reading

    func refresh() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        await refreshKeys()
        guard key != nil, serverState != .off else {
            changes = []
            refused = []
            return
        }
        do {
            let response = try await call("GET", "/api/approvals/challenges")
            guard response.status == 200 else {
                problem = response.message
                return
            }
            let list = try JSONDecoder().decode(ChallengeList.self, from: response.data)
            var good: [PreparedApproval] = []
            var bad: [String] = []
            for view in list.challenges {
                if let checked = try? PreparedApproval.check(view) { good.append(checked) } else { bad.append(view.id) }
            }
            changes = good
            refused = bad.filter(Canonical.isChallengeId)
        } catch {
            problem = error.localizedDescription
        }
    }

    private func refreshKeys() async {
        guard let key else { return }
        do {
            let response = try await call("GET", "/api/approvals/keys")
            if response.status == 404 {
                serverState = .off
                return
            }
            guard response.status == 200 else {
                problem = response.message
                return
            }
            let list = try JSONDecoder().decode(KeyList.self, from: response.data)
            if let mine = list.keys.first(where: { $0.id == key.keyId }) {
                serverState = mine.revokedAt == nil ? .added(name: ApprovalText.visible(mine.deviceName)) : .removed
            } else {
                serverState = .notAdded
            }
        } catch {
            problem = error.localizedDescription
        }
    }

    private func fetchOne(_ id: String) async throws -> PreparedApproval {
        guard Canonical.isChallengeId(id) else { throw ApprovalError.mismatch }
        let response = try await call("GET", "/api/approvals/challenges/\(id)")
        if response.status == 404 { throw ApprovalError.server("That change isn't waiting any more.") }
        guard response.status == 200 else { throw ApprovalError.server(response.message) }
        let view = try JSONDecoder().decode(ApprovalChallengeView.self, from: response.data)
        guard view.id == id else { throw ApprovalError.mismatch }
        return try PreparedApproval.check(view)
    }

    // MARK: - Answering

    /// Signs the change after Face ID and sends the signature. Only ever
    /// called from the Approve button
    @discardableResult
    func approve(_ item: PreparedApproval) async -> Bool {
        guard !busy else { return false }
        guard let key else {
            problem = OwnerKeyError.missing.localizedDescription
            return false
        }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            // Read again: what is signed is exactly what was shown
            let fresh = try await fetchOne(item.id)
            guard fresh.bytes == item.bytes else { throw ApprovalError.mismatch }
            guard fresh.pending else { throw ApprovalError.server("This change was already answered.") }
            let bytes = fresh.bytes
            let reason = String((fresh.description ?? "Approve a change this app doesn't know").prefix(140))
            let signature = try await Task.detached(priority: .userInitiated) {
                try OwnerKey.sign(bytes, reason: reason, expected: key)
            }.value
            let fields = ["keyId": key.keyId, "signature": signature.base64EncodedString()]
            let data = try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
            let response = try await call(
                "POST", "/api/approvals/challenges/\(item.id)/sign", body: String(decoding: data, as: UTF8.self)
            )
            guard response.status == 200 else { throw ApprovalError.server(Self.signFailure(response)) }
            Haptics.play("success")
            note = "Approved. The page that asked goes ahead."
            opened = nil
            await refresh()
            return true
        } catch {
            if case OwnerKeyError.cancelled = error {
                problem = error.localizedDescription
            } else {
                Haptics.play("error")
                problem = error.localizedDescription
            }
            return false
        }
    }

    func deny(id: String) async {
        guard Canonical.isChallengeId(id), !busy else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            let response = try await call("POST", "/api/approvals/challenges/\(id)/deny")
            if response.status == 200 {
                note = "Cancelled. Nothing was changed."
                if opened?.id == id { opened = nil }
            } else {
                problem = response.message
            }
        } catch {
            problem = error.localizedDescription
        }
        await refresh()
    }

    private static func signFailure(_ response: PageResponse) -> String {
        switch response.object["reason"] as? String {
        case "expired": return "It ran out of time. Ask again from the page."
        case "not_pending", "already_used": return "This change was already answered."
        case "not_found": return "That change isn't waiting any more."
        case "unknown_key": return "This iPhone's key isn't added on this server."
        case "revoked_key": return "This iPhone was removed on the server. Add it again."
        case "bad_signature", "malformed_signature": return "The server didn't accept the signature."
        default: return response.message
        }
    }

    // MARK: - Calls through the page

    struct PageResponse {
        let status: Int
        let text: String

        var data: Data { Data(text.utf8) }

        var object: [String: Any] {
            (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        }

        /// The server's error in plain words
        var message: String {
            let body = object
            if let message = body["message"] as? String { return message }
            if body["error"] as? String == "user_only" {
                switch body["reason"] as? String {
                case "no_proof": return "The server restarted since the page loaded. Reload AgentOS and try again."
                case "no_session": return "Sign in to AgentOS in the app first."
                default: return "The server only takes this from AgentOS's own page."
                }
            }
            if status == 0 { return "The server sent the app somewhere else (a sign-in page?). Sign in to AgentOS first." }
            if let error = body["error"] as? String { return error }
            return "The server answered \(status)."
        }
    }

    private struct ChallengeList: Decodable {
        let challenges: [ApprovalChallengeView]
    }

    private struct KeyList: Decodable {
        struct Key: Decodable {
            let id: String
            let deviceName: String
            let revokedAt: Int64?
        }

        let keys: [Key]
    }

    private static let fetchScript = """
        const headers = {};
        if (body !== null) headers['Content-Type'] = 'application/json';
        if (approval !== null) headers['x-agentos-approval'] = approval;
        const res = await fetch(path, {
          method, headers, body: body === null ? undefined : body,
          credentials: 'same-origin', cache: 'no-store', redirect: 'manual'
        });
        return { status: res.status, text: await res.text() };
        """

    /// One call to the server from inside the page (only the paths above:
    /// fixed, with checked ids)
    private func call(_ method: String, _ path: String, body: String? = nil, approval: String? = nil) async throws -> PageResponse {
        guard let model, let web = model.webView, !web.isLoading, Self.sameOrigin(web.url, model.server) else {
            throw ApprovalError.noPage
        }
        let arguments: [String: Any] = [
            "method": method,
            "path": path,
            "body": body ?? NSNull(),
            "approval": approval ?? NSNull(),
        ]
        return try await withCheckedThrowingContinuation { continuation in
            web.callAsyncJavaScript(Self.fetchScript, arguments: arguments, in: nil, in: .defaultClient) { result in
                switch result {
                case .success(let value):
                    let answer = value as? [String: Any]
                    let status = (answer?["status"] as? NSNumber)?.intValue ?? 0
                    let text = answer?["text"] as? String ?? ""
                    continuation.resume(returning: PageResponse(status: status, text: text))
                case .failure(let error):
                    continuation.resume(throwing: ApprovalError.server("Couldn't reach the server: \(error.localizedDescription)"))
                }
            }
        }
    }

    private static func sameOrigin(_ page: URL?, _ server: URL) -> Bool {
        guard let page else { return false }
        return page.scheme?.lowercased() == server.scheme?.lowercased()
            && page.host()?.lowercased() == server.host()?.lowercased()
            && page.port == server.port
    }
}
