import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// This iPhone's approval key, as the server knows it
struct OwnerKeyInfo: Equatable {
    /// The P-256 public key, 65 bytes X9.63 (SecKeyCopyExternalRepresentation)
    let publicKey: Data
    /// Hex of the first 16 bytes of SHA-256 of `publicKey` (the server's key id)
    let keyId: String
    /// A software key on the Simulator, which the server takes only in its test rig
    let test: Bool

    var publicKeyBase64: String { publicKey.base64EncodedString() }

    /// "da16 fcf0 616c", for the screen
    var shortId: String {
        let head = Array(keyId.prefix(12))
        return stride(from: 0, to: head.count, by: 4)
            .map { String(head[$0..<min($0 + 4, head.count)]) }
            .joined(separator: " ")
    }
}

enum OwnerKeyError: LocalizedError {
    case create(String)
    case missing
    case publicKey(String)
    case sign(String)
    case cancelled
    case check

    var errorDescription: String? {
        switch self {
        case .create(let why): return "Couldn't make the key: \(why)"
        case .missing: return "There is no approval key on this iPhone. Add this iPhone first."
        case .publicKey(let why): return "Couldn't read the key's public half: \(why)"
        case .sign(let why): return "Couldn't sign: \(why)"
        case .cancelled: return "Face ID was cancelled, nothing was approved."
        case .check: return "The signature didn't check out on this iPhone, so it wasn't sent."
        }
    }
}

/// The owner's approval key: P-256 in the Secure Enclave, usable only after
/// Face ID or Touch ID (`.biometryAny`), never leaving this iPhone and not
/// restored to another one (`WhenUnlockedThisDeviceOnly`). On the Simulator,
/// which has no Secure Enclave, a software key marked as a test key.
/// Every call may block (the Keychain, Face ID): run them off the main thread.
enum OwnerKey {
    static let tag = Data("org.elabx.agentos.ownerkey".utf8)

    #if targetEnvironment(simulator)
    static let isTest = true
    #else
    static let isTest = false
    #endif

    /// The key already on this iPhone, or nil
    static func load() -> OwnerKeyInfo? {
        if let key = privateKey(context: silentContext()), let found = try? info(of: key) { return found }
        #if targetEnvironment(simulator)
        if let soft = SimulatorKey.load() { return info(point: soft.publicKey.x963Representation) }
        #endif
        return nil
    }

    /// Makes a new key, replacing any old one. Creating it asks for nothing;
    /// using it asks for Face ID
    static func create() throws -> OwnerKeyInfo {
        delete()
        var error: Unmanaged<CFError>?
        #if targetEnvironment(simulator)
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            ] as [String: Any],
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
            // An unsigned Simulator build may have no Keychain: keep the
            // test key in the app's own settings instead
            let why = describe(error)
            if let soft = SimulatorKey.create() { return info(point: soft.publicKey.x963Representation) }
            throw OwnerKeyError.create(why)
        }
        return try info(of: key)
        #else
        guard let access = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage, .biometryAny],
            &error
        ) else {
            throw OwnerKeyError.create("access control: \(describe(error))")
        }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessControl as String: access,
            ] as [String: Any],
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
            throw OwnerKeyError.create("Secure Enclave: \(describe(error))")
        }
        return try info(of: key)
        #endif
    }

    /// Deletes the key from this iPhone (the server keeps its public half
    /// until it is removed there too)
    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        ]
        SecItemDelete(query as CFDictionary)
        #if targetEnvironment(simulator)
        SimulatorKey.delete()
        #endif
    }

    /// DER (X9.62) ECDSA P-256 SHA-256 signature over `data`, after Face ID
    /// (the key's access control asks, with `reason` on the prompt). Checked
    /// against `expected`'s public key before it is returned
    static func sign(_ data: Data, reason: String, expected: OwnerKeyInfo) throws -> Data {
        let signature: Data
        let context = LAContext()
        context.localizedReason = reason
        if let key = privateKey(context: context) {
            var error: Unmanaged<CFError>?
            guard let made = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, data as CFData, &error) as Data? else {
                if let failure = error?.takeRetainedValue() {
                    let ns = failure as Error as NSError
                    if ns.code == Int(errSecUserCanceled) || ns.code == LAError.userCancel.rawValue
                        || ns.code == LAError.appCancel.rawValue || ns.code == LAError.systemCancel.rawValue {
                        throw OwnerKeyError.cancelled
                    }
                    throw OwnerKeyError.sign("\(ns.localizedDescription) [\(ns.domain) \(ns.code)]")
                }
                throw OwnerKeyError.sign("no reason was given")
            }
            signature = made
        } else {
            #if targetEnvironment(simulator)
            guard let soft = SimulatorKey.load() else { throw OwnerKeyError.missing }
            do {
                signature = try soft.signature(for: data).derRepresentation
            } catch {
                throw OwnerKeyError.sign(error.localizedDescription)
            }
            #else
            throw OwnerKeyError.missing
            #endif
        }
        guard verify(signature: signature, data: data, publicKey: expected.publicKey) else { throw OwnerKeyError.check }
        return signature
    }

    /// A DER signature over `data` by the X9.63 `publicKey`
    static func verify(signature: Data, data: Data, publicKey: Data) -> Bool {
        guard let key = try? P256.Signing.PublicKey(x963Representation: publicKey),
              let parsed = try? P256.Signing.ECDSASignature(derRepresentation: signature) else { return false }
        return key.isValidSignature(parsed, for: data)
    }

    /// The server's id for a public key
    static func keyId(of point: Data) -> String {
        SHA256.hash(data: point).prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: - Keychain

    /// Finds the key without asking for anything
    private static func silentContext() -> LAContext {
        let context = LAContext()
        context.interactionNotAllowed = true
        return context
    }

    private static func privateKey(context: LAContext) -> SecKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecReturnRef as String: true,
            kSecUseAuthenticationContext as String: context,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() else { return nil }
        return (item as! SecKey)
    }

    private static func info(of privateKey: SecKey) throws -> OwnerKeyInfo {
        guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
            throw OwnerKeyError.publicKey("the key has no public half")
        }
        var error: Unmanaged<CFError>?
        guard let point = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
            throw OwnerKeyError.publicKey(describe(error))
        }
        guard point.count == 65, point.first == 0x04 else {
            throw OwnerKeyError.publicKey("expected 65 bytes starting 04, got \(point.count)")
        }
        return info(point: point)
    }

    private static func info(point: Data) -> OwnerKeyInfo {
        OwnerKeyInfo(publicKey: point, keyId: keyId(of: point), test: isTest)
    }

    /// A CFError in plain words, with its domain and code (an OSStatus for
    /// the Keychain) so a failure can be looked up
    static func describe(_ error: Unmanaged<CFError>?) -> String {
        guard let error = error?.takeRetainedValue() else { return "no reason was given" }
        let ns = error as Error as NSError
        return "\(ns.localizedDescription) [\(ns.domain) \(ns.code)]"
    }
}

#if targetEnvironment(simulator)
/// The Simulator's test key when its Keychain refuses (an unsigned build):
/// a software key in the app's settings. Never on a device
private enum SimulatorKey {
    static let defaultsKey = "approvalSimulatorKey"

    static func load() -> P256.Signing.PrivateKey? {
        guard let raw = UserDefaults.standard.data(forKey: defaultsKey) else { return nil }
        return try? P256.Signing.PrivateKey(rawRepresentation: raw)
    }

    static func create() -> P256.Signing.PrivateKey? {
        let key = P256.Signing.PrivateKey()
        UserDefaults.standard.set(key.rawRepresentation, forKey: defaultsKey)
        return key
    }

    static func delete() {
        UserDefaults.standard.removeObject(forKey: defaultsKey)
    }
}
#endif
