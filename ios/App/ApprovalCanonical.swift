import CryptoKit
import Foundation

/// One template parameter of a change: text or a whole number
enum ApprovalParam: Decodable, Equatable {
    case string(String)
    case number(Int64)

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let text = try? container.decode(String.self) {
            self = .string(text)
        } else {
            self = .number(try container.decode(Int64.self))
        }
    }

    var text: String {
        switch self {
        case .string(let text): return text
        case .number(let number): return String(number)
        }
    }

    var canonical: CanonicalValue {
        switch self {
        case .string(let text): return .string(text)
        case .number(let number): return .integer(number)
        }
    }
}

struct ApprovalAsker: Decodable, Equatable {
    /// "iPhone, Safari": the device the change was asked from
    let deviceLabel: String
    let deviceId: String?
}

/// Every field the phone signs (lib/owner-approval/canonical.ts ApprovalChallenge)
struct ApprovalChallenge: Decodable, Equatable {
    let id: String
    let nonce: String
    let method: String
    let path: String
    let kind: String
    let params: [String: ApprovalParam]
    let bodyHash: String
    let asker: ApprovalAsker
    /// ms since the epoch
    let createdAt: Int64
    let expiresAt: Int64

    var canonical: CanonicalValue {
        .object([
            "id": .string(id),
            "nonce": .string(nonce),
            "method": .string(method),
            "path": .string(path),
            "kind": .string(kind),
            "params": .object(params.mapValues(\.canonical)),
            "bodyHash": .string(bodyHash),
            "asker": .object([
                "deviceLabel": .string(asker.deviceLabel),
                "deviceId": asker.deviceId.map(CanonicalValue.string) ?? .null,
            ]),
            "createdAt": .integer(createdAt),
            "expiresAt": .integer(expiresAt),
        ])
    }
}

/// What the server sends about one challenge (store.ts ChallengeView)
struct ApprovalChallengeView: Decodable {
    let id: String
    /// pending, approved, denied, expired or spent
    let status: String
    let kind: String
    /// The server's own words for it: shown small, never as the description
    let summary: String
    let words: [String]
    let createdAt: Int64
    let expiresAt: Int64
    let challenge: ApprovalChallenge
    /// The exact bytes to sign, base64
    let bytes: String
    let keyId: String?
}

/// A JSON value as canonical.ts writes it
indirect enum CanonicalValue {
    case null
    case bool(Bool)
    case integer(Int64)
    case string(String)
    case array([CanonicalValue])
    case object([String: CanonicalValue])
}

enum CanonicalError: Error {
    case notSafeInteger
}

/// lib/owner-approval/canonical.ts in Swift: object keys sorted by UTF-16
/// code unit at every level, no whitespace, strings escaped as
/// JSON.stringify escapes them, safe integers only, after a fixed domain line
enum Canonical {
    static let domain = "agentos-approval-v1\n"
    static let maxSafeInteger: Int64 = 9_007_199_254_740_991

    static func json(_ value: CanonicalValue) throws -> String {
        switch value {
        case .null:
            return "null"
        case .bool(let flag):
            return flag ? "true" : "false"
        case .integer(let number):
            guard number >= -maxSafeInteger, number <= maxSafeInteger else { throw CanonicalError.notSafeInteger }
            return String(number)
        case .string(let text):
            return quote(text)
        case .array(let items):
            return "[" + (try items.map { try json($0) }).joined(separator: ",") + "]"
        case .object(let fields):
            let keys = fields.keys.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
            var parts: [String] = []
            for key in keys {
                guard let field = fields[key] else { continue }
                parts.append(quote(key) + ":" + (try json(field)))
            }
            return "{" + parts.joined(separator: ",") + "}"
        }
    }

    /// A string as JSON.stringify writes it: \" \\ \b \f \n \r \t, other
    /// control characters as \u00xx (lower case), everything else as it is
    static func quote(_ text: String) -> String {
        var out = "\""
        for scalar in text.unicodeScalars {
            switch scalar.value {
            case 0x22: out += "\\\""
            case 0x5C: out += "\\\\"
            case 0x08: out += "\\b"
            case 0x0C: out += "\\f"
            case 0x0A: out += "\\n"
            case 0x0D: out += "\\r"
            case 0x09: out += "\\t"
            case 0x00..<0x20: out += String(format: "\\u%04x", scalar.value)
            default: out.unicodeScalars.append(scalar)
            }
        }
        out += "\""
        return out
    }

    /// The bytes the phone signs for this challenge
    static func bytes(_ challenge: ApprovalChallenge) throws -> Data {
        Data((domain + (try json(challenge.canonical))).utf8)
    }

    /// The two words for these bytes (words.ts approvalWords)
    static func words(_ bytes: Data) -> [String] {
        let digest = Array(SHA256.hash(data: bytes))
        return [ApprovalTables.adjectives[Int(digest[0])], ApprovalTables.nouns[Int(digest[1])]]
    }

    static func isChallengeId(_ id: String) -> Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
    }
}

/// A change in plain words, from the app's own templates (ApprovalTables,
/// generated from actions.ts): the server's text is never the description
enum ApprovalText {
    /// The template filled in, or nil for a kind this app doesn't know
    static func render(kind: String, params: [String: ApprovalParam]) -> String? {
        guard let template = ApprovalTables.templates[kind] else { return nil }
        var out = ""
        var index = template.startIndex
        while index < template.endIndex {
            let ch = template[index]
            if ch == "{", let close = template[index...].firstIndex(of: "}") {
                let name = template[template.index(after: index)..<close]
                if !name.isEmpty, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }) {
                    out += params[String(name)].map { visible($0.text) } ?? ""
                    index = template.index(after: close)
                    continue
                }
            }
            out.append(ch)
            index = template.index(after: index)
        }
        return out
    }

    /// The parameters as name and value, sorted, for a kind this app doesn't know
    static func rows(_ params: [String: ApprovalParam]) -> [(name: String, value: String)] {
        params.keys.sorted().map { (name: visible($0), value: visible(params[$0]?.text ?? "")) }
    }

    /// One visible line: control, zero-width and direction characters become
    /// spaces (as actions.ts cleanParam), so a name can't hide or reorder text
    static func visible(_ text: String) -> String {
        var out = ""
        for scalar in text.unicodeScalars {
            let v = scalar.value
            let unseen = v < 0x20 || (0x7F...0x9F).contains(v) || v == 0xAD || (0x200B...0x200F).contains(v)
                || (0x2028...0x202E).contains(v) || (0x2060...0x2069).contains(v) || v == 0xFEFF
            out.unicodeScalars.append(unseen ? " " : scalar)
        }
        return out.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}

#if DEBUG
/// The pinned vector of tests/unit/owner-approval-crypto.test.ts, checked
/// at launch in debug builds (the project has no test target): the Swift
/// canonical bytes, their SHA-256, the two words, and the iOS contract
/// signature and key id
enum ApprovalSelfCheck {
    static func run() {
        let challenge = ApprovalChallenge(
            id: "00112233445566778899aabbccddeeff",
            nonce: "0f1e2d3c4b5a69788796a5b4c3d2e1f0",
            method: "POST",
            path: "/api/pulls/merge",
            kind: "pull.merge",
            params: [
                "repo": .string("elabx-org/agent-os"),
                "number": .number(286),
                "note": .string("caf\u{e9} \u{201c}quoted\u{201d} \\ \n"),
            ],
            bodyHash: "a91e15b84246cdd77d0320c337190e96409fc162e2754ff1aab332f63bd75e11",
            asker: ApprovalAsker(deviceLabel: "iPhone, AgentOS app", deviceId: nil),
            createdAt: 1_764_806_400_000,
            expiresAt: 1_764_806_520_000
        )
        guard let bytes = try? Canonical.bytes(challenge) else {
            assertionFailure("Phone approval self-check: the golden challenge didn't encode")
            return
        }
        let sha = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        assert(bytes.count == 444, "Phone approval self-check: \(bytes.count) bytes, expected 444")
        assert(
            sha == "8cf29b7a2d0bfba461f462780e1913e3621a45edb6fb93d7c14a9116314ae123",
            "Phone approval self-check: canonical bytes differ from the server's: \(String(decoding: bytes, as: UTF8.self))"
        )
        assert(Canonical.words(bytes) == ["pure", "umbrella"], "Phone approval self-check: words \(Canonical.words(bytes))")
        let key = Data(base64Encoded: "BKcS/VIH6SoOj2ARDRYdEbJuLxLMTdrmcDZEw+J5aIPqk1+QisPZsKaQFQP8VlH7HtjgIRnPoJP2CIY1b5cvcGg=") ?? Data()
        let signature = Data(base64Encoded: "MEUCIQC01M5jKh3dG9SnZVXBR6pzi2SmPXAXRGhkR0WjFDkWIwIgUfOJK9v7vCaQxokvHasyQ17feODUkTmnNHPuo/3hZ1g=") ?? Data()
        assert(OwnerKey.verify(signature: signature, data: bytes, publicKey: key), "Phone approval self-check: the pinned signature didn't verify")
        var tampered = bytes
        tampered[tampered.count - 3] ^= 1
        assert(!OwnerKey.verify(signature: signature, data: tampered, publicKey: key), "Phone approval self-check: a tampered message verified")
        assert(OwnerKey.keyId(of: key) == "da16fcf0616c52fb6bce0d76bc0ee68e", "Phone approval self-check: key id \(OwnerKey.keyId(of: key))")
        assert(
            Canonical.quote("a\u{0}\u{1f}\u{7f}\u{2028}\"\\\t") == "\"a\\u0000\\u001f\u{7f}\u{2028}\\\"\\\\\\t\"",
            "Phone approval self-check: string escaping"
        )
        assert(
            (try? Canonical.json(.object(["b": .array([.integer(1), .object(["d": .bool(true), "c": .null])]), "a": .string("x")])))
                == "{\"a\":\"x\",\"b\":[1,{\"c\":null,\"d\":true}]}",
            "Phone approval self-check: key order"
        )
        assert(
            ApprovalText.render(kind: "pull.merge", params: ["repo": .string("elabx-org/agent-os"), "number": .number(286)])
                == "Merge pull request #286 in elabx-org/agent-os",
            "Phone approval self-check: template"
        )
        print("Phone approval self-check passed")
    }
}
#endif
