import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// This Mac's approval key, as the server knows it
struct OwnerKeyInfo: Equatable {
  /// The P-256 public key, 65 bytes X9.63 (0x04, x, y)
  let publicKey: Data
  /// Hex of the first 16 bytes of SHA-256 of `publicKey` (the server's key id)
  let keyId: String
  /// A software key, which only an AgentOS started with
  /// AGENTOS_APPROVAL_TEST_KEY=1 takes
  let test: Bool

  var shortId: String { ApprovalCrypto.shortId(keyId) }
}

enum OwnerKeyError: LocalizedError {
  case create(String)
  case noEnclave
  case missing
  case sign(String)
  case cancelled
  case check
  /// errSecInteractionNotAllowed (-25308): the Mac is locked
  case locked

  var errorDescription: String? {
    switch self {
    case .create(let why): return Strings.approvalCreateFailed(why)
    case .noEnclave: return Strings.approvalNoEnclave
    case .missing: return Strings.approvalNoKey
    case .sign(let why): return Strings.approvalSignFailed(why)
    case .cancelled: return Strings.approvalCancelled
    case .check: return Strings.approvalCheckFailed
    case .locked: return Strings.approvalUnlockFirst
    }
  }
}

/// The owner's approval key on this Mac: P-256 in the Secure Enclave
/// (CryptoKit), usable only after Touch ID, an Apple Watch or the login
/// password (`.userPresence`), asked for on every signature. The private
/// key never leaves the Enclave: what is stored is its wrapped form
/// (dataRepresentation), which only this Mac's Enclave can use, in a 0600
/// file under Application Support. No Keychain item, so no entitlement or
/// access group: the app's ad hoc signature is enough.
///
/// AGENTOS_APPROVAL_TEST_KEY=1 in the app's environment (a dev run) makes a
/// software key instead, marked as a test key, which only a server started
/// with the same variable takes: the Mac's counterpart of the iPhone
/// Simulator's key. It never asks for presence, so automated runs can sign.
///
/// Every call may block (files, the Enclave, the presence prompt): run them
/// off the main thread.
enum OwnerKey {
  static var testMode: Bool { ProcessInfo.processInfo.environment["AGENTOS_APPROVAL_TEST_KEY"] == "1" }

  /// Application Support/AgentOS/Approval: the installed app's. A copy
  /// run from anywhere else keeps its own (Approval-dev), and a test run
  /// another again (Approval-test), so neither replaces the real key
  static var folder: URL {
    let support =
      FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? Backend.home.appendingPathComponent("Library/Application Support", isDirectory: true)
    let name: String
    if testMode {
      name = "Approval-test"
    } else if Bundle.main.bundlePath == "/Applications/AgentOS.app" {
      name = "Approval"
    } else {
      name = "Approval-dev"
    }
    return support.appendingPathComponent("AgentOS", isDirectory: true).appendingPathComponent(name, isDirectory: true)
  }

  /// { "kind": "enclave" | "test", "publicKey": base64 } (nothing secret)
  private static var infoFile: URL { folder.appendingPathComponent("key.json") }
  /// The Enclave's wrapped key, or the test key's raw bytes
  private static var keyFile: URL { folder.appendingPathComponent("key.bin") }

  /// The key already on this Mac, or nil. Reads two files: never the
  /// Enclave, so it never asks for anything
  static func load() -> OwnerKeyInfo? {
    guard let data = try? Data(contentsOf: infoFile),
      let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let kind = json["kind"] as? String, kind == "enclave" || kind == "test",
      let text = json["publicKey"] as? String, let point = Data(base64Encoded: text),
      point.count == 65, point.first == 0x04,
      FileManager.default.fileExists(atPath: keyFile.path)
    else { return nil }
    return OwnerKeyInfo(publicKey: point, keyId: ApprovalCrypto.keyId(of: point), test: kind == "test")
  }

  /// Makes a new key, replacing any old one. Making it asks for nothing;
  /// using it asks for presence
  static func create() throws -> OwnerKeyInfo {
    delete()
    if testMode {
      let key = P256.Signing.PrivateKey()
      return try store(kind: "test", key: key.rawRepresentation, point: key.publicKey.x963Representation)
    }
    guard SecureEnclave.isAvailable else { throw OwnerKeyError.noEnclave }
    var error: Unmanaged<CFError>?
    guard
      let access = SecAccessControlCreateWithFlags(
        kCFAllocatorDefault, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error)
    else {
      let why = describe(error)
      if ApprovalAnswers.keyProblem(code: 0, description: why) != nil { throw OwnerKeyError.locked }
      throw OwnerKeyError.create("access control: \(why)")
    }
    let key: SecureEnclave.P256.Signing.PrivateKey
    do {
      key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    } catch {
      if isLocked(error) { throw OwnerKeyError.locked }
      throw OwnerKeyError.create("Secure Enclave: \(describe(error))")
    }
    return try store(kind: "enclave", key: key.dataRepresentation, point: key.publicKey.x963Representation)
  }

  /// Deletes the key from this Mac (the server keeps its public half until
  /// it is removed there too)
  static func delete() {
    try? FileManager.default.removeItem(at: keyFile)
    try? FileManager.default.removeItem(at: infoFile)
  }

  /// DER (X9.62) ECDSA P-256 SHA-256 signature over `data`, after presence
  /// (Touch ID, a Watch or the password, with `reason` on the prompt).
  /// Checked against `expected`'s public key before it is returned.
  /// Only the Approve button of the Phone approval window calls this
  /// (build.sh fails the build otherwise)
  static func sign(_ data: Data, reason: String, expected: OwnerKeyInfo) throws -> Data {
    guard let found = load(), found == expected, let blob = try? Data(contentsOf: keyFile) else {
      throw OwnerKeyError.missing
    }
    let signature: Data
    if found.test {
      do {
        signature = try P256.Signing.PrivateKey(rawRepresentation: blob).signature(for: data).derRepresentation
      } catch {
        throw OwnerKeyError.sign(describe(error))
      }
    } else {
      let context = LAContext()
      context.localizedReason = reason
      do {
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
        signature = try key.signature(for: data).derRepresentation
      } catch {
        if isCancel(error) { throw OwnerKeyError.cancelled }
        if isLocked(error) { throw OwnerKeyError.locked }
        throw OwnerKeyError.sign(describe(error))
      }
    }
    guard verify(signature: signature, data: data, publicKey: expected.publicKey) else { throw OwnerKeyError.check }
    return signature
  }

  /// A DER signature over `data` by the X9.63 `publicKey`
  static func verify(signature: Data, data: Data, publicKey: Data) -> Bool {
    ApprovalCrypto.verify(signature: signature, data: data, publicKey: publicKey)
  }

  /// The server's id for a public key
  static func keyId(of point: Data) -> String { ApprovalCrypto.keyId(of: point) }

  // MARK: - Files

  private static func store(kind: String, key: Data, point: Data) throws -> OwnerKeyInfo {
    guard point.count == 65, point.first == 0x04 else {
      throw OwnerKeyError.create("expected 65 bytes starting 04, got \(point.count)")
    }
    let manager = FileManager.default
    do {
      try manager.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
      let info = ApprovalBodies.json(["kind": kind, "publicKey": point.base64EncodedString()])
      for (file, data) in [(keyFile, key), (infoFile, info)] {
        guard manager.createFile(atPath: file.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
          throw OwnerKeyError.create("couldn't write \(file.lastPathComponent)")
        }
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
      }
    } catch let error as OwnerKeyError {
      delete()
      throw error
    } catch {
      delete()
      throw OwnerKeyError.create(error.localizedDescription)
    }
    return OwnerKeyInfo(publicKey: point, keyId: ApprovalCrypto.keyId(of: point), test: kind == "test")
  }

  // MARK: - Errors

  /// The person cancelled the prompt (or the system did)
  private static func isCancel(_ error: Error) -> Bool {
    if let la = error as? LAError {
      return la.code == .userCancel || la.code == .appCancel || la.code == .systemCancel
    }
    let ns = error as NSError
    if ns.code == Int(errSecUserCanceled) { return true }
    if ns.domain == LAErrorDomain {
      return [LAError.Code.userCancel.rawValue, LAError.Code.appCancel.rawValue, LAError.Code.systemCancel.rawValue]
        .contains(ns.code)
    }
    return String(describing: error).lowercased().contains("cancel")
  }

  /// The Enclave refused because the Mac is locked (-25308), whichever
  /// way CryptoKit wraps it
  private static func isLocked(_ error: Error) -> Bool {
    let ns = error as NSError
    if ApprovalAnswers.keyProblem(code: ns.code, description: describe(error)) != nil { return true }
    if let inner = ns.userInfo[NSUnderlyingErrorKey] as? NSError {
      return ApprovalAnswers.keyProblem(code: inner.code, description: "") != nil
    }
    return ApprovalAnswers.keyProblem(code: 0, description: String(describing: error)) != nil
  }

  /// An error in plain words, with its domain and code so it can be looked up
  static func describe(_ error: Error) -> String {
    let ns = error as NSError
    return "\(ns.localizedDescription) [\(ns.domain) \(ns.code)]"
  }

  static func describe(_ error: Unmanaged<CFError>?) -> String {
    guard let error = error?.takeRetainedValue() else { return "no reason was given" }
    return describe(error as Error)
  }
}
