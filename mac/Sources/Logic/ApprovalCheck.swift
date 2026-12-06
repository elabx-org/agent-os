import CryptoKit
import Foundation

// Phone approval on this Mac (the Mac as a second approver): what can be
// worked out without AppKit, the key or the server, so ./test.sh covers it.
// ApprovalCanonical.swift and ApprovalTables.swift beside it are the iPhone
// app's own files, copied by ios/scripts/approval-tables.ts.

/// One challenge checked and ready to show: the bytes rebuilt here from
/// its fields matched the server's, the words come from those bytes, and
/// the description from the app's own template (never the server's text)
struct PreparedApproval: Equatable {
  struct Param: Equatable {
    let name: String
    let value: String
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

  /// Refuses a challenge whose bytes this app wouldn't write the same way
  static func check(_ view: ApprovalChallengeView) throws -> PreparedApproval {
    let c = view.challenge
    guard Canonical.isChallengeId(view.id), c.id == view.id else { throw ApprovalCheckError.mismatch }
    guard let sent = Data(base64Encoded: view.bytes), let rebuilt = try? Canonical.bytes(c), sent == rebuilt else {
      throw ApprovalCheckError.mismatch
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

  /// What the presence prompt says ("AgentOS is trying to …"): the
  /// change and its two words, at most 140 characters
  var reason: String {
    let what = description ?? Strings.approvalUnknownKind
    let words = self.words.count == 2 ? " (\(self.words[0]) \(self.words[1]))" : ""
    return String(("approve “" + TextSafety.oneLine(what, max: 100) + "”" + words).prefix(140))
  }
}

enum ApprovalCheckError: Error, Equatable {
  case mismatch
}

/// The server's lists, as the Mac reads them
struct ApprovalChallengeList: Decodable {
  let challenges: [ApprovalChallengeView]
}

struct ApprovalKeyList: Decodable {
  struct Key: Decodable {
    let id: String
    let deviceName: String
    let revokedAt: Int64?
    /// "iphone" or "mac"; missing from a server older than migration 92
    let platform: String?
  }

  let keys: [Key]
}

/// The key maths the Mac shares with the server (store.ts keyIdOf,
/// verify.ts): no Secure Enclave here
enum ApprovalCrypto {
  /// A DER signature over `data` by the X9.63 `publicKey`
  static func verify(signature: Data, data: Data, publicKey: Data) -> Bool {
    guard let key = try? P256.Signing.PublicKey(x963Representation: publicKey),
      let parsed = try? P256.Signing.ECDSASignature(derRepresentation: signature)
    else { return false }
    return key.isValidSignature(parsed, for: data)
  }

  /// The server's id for a public key: SHA-256 of the 65-byte point, first 16 bytes, hex
  static func keyId(of point: Data) -> String {
    SHA256.hash(data: point).prefix(16).map { String(format: "%02x", $0) }.joined()
  }

  /// "da16 fcf0 616c", for the window
  static func shortId(_ keyId: String) -> String {
    let head = Array(keyId.prefix(12))
    return stride(from: 0, to: head.count, by: 4)
      .map { String(head[$0..<min($0 + 4, head.count)]) }
      .joined(separator: " ")
  }
}

/// The bodies the Mac sends: JSON with sorted keys, so a request repeated
/// after approval carries the same bytes
enum ApprovalBodies {
  static func json(_ fields: [String: Any]) -> Data {
    (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
  }

  /// POST /api/approvals/keys: this Mac's public key, named, as a Mac
  static func enrol(publicKey: Data, deviceName: String, test: Bool) -> Data {
    let name = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
    var fields: [String: Any] = [
      "publicKey": publicKey.base64EncodedString(),
      "deviceName": name.isEmpty ? "Mac" : String(name.prefix(60)),
      "platform": "mac",
    ]
    if test { fields["test"] = true }
    return json(fields)
  }

  /// POST /api/approvals/challenges/<id>/sign
  static func sign(keyId: String, signature: Data) -> Data {
    json(["keyId": keyId, "signature": signature.base64EncodedString()])
  }
}

/// What the server's answers mean, in the window's words
enum ApprovalAnswers {
  static func object(_ data: Data) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
  }

  /// The server's refusal in plain words
  static func message(status: Int, _ body: [String: Any]) -> String {
    if status == 0 { return Strings.approvalNoAnswer }
    if let message = body["message"] as? String { return ApprovalText.visible(message) }
    if body["error"] as? String == "user_only" {
      switch body["reason"] as? String {
      case "no_proof": return Strings.approvalRestarted
      case "no_session": return Strings.approvalSignIn
      default: return Strings.approvalOnlyHere
      }
    }
    if let error = body["error"] as? String { return ApprovalText.visible(error) }
    return Strings.errorCode(status)
  }

  /// A refused signature, by the server's reason
  static func signFailure(status: Int, _ body: [String: Any]) -> String {
    switch body["reason"] as? String {
    case "expired": return Strings.approvalExpired
    case "not_pending", "already_used": return Strings.approvalAlreadyAnswered
    case "not_found": return Strings.approvalGone
    case "unknown_key": return Strings.approvalUnknownKey
    case "revoked_key": return Strings.approvalRevokedKey
    case "bad_signature", "malformed_signature": return Strings.approvalBadSignature
    default: return message(status: status, body)
    }
  }

  /// "1:42 left", or that it ran out
  static func timeLeft(until: Date, now: Date = Date()) -> String {
    let seconds = Int(until.timeIntervalSince(now).rounded(.down))
    guard seconds > 0 else { return Strings.approvalRanOut }
    return Strings.approvalLeft(String(format: "%d:%02d", seconds / 60, seconds % 60))
  }
}
