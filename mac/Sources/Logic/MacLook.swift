import Foundation

/// The window's look, read once at launch: the standard look, or the glass
/// test (AGENTOS_MAC_LOOK=glass, or `defaults write com.agentos.mac look
/// glass`). No settings show it; anything unknown is the standard look.
enum MacLook: String, Equatable {
  case standard
  case glass

  /// The environment wins over the defaults key; blank or unknown values
  /// count as not set
  static func resolve(env: String?, defaults: String?) -> MacLook {
    for raw in [env, defaults] {
      guard let word = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !word.isEmpty else {
        continue
      }
      return MacLook(rawValue: word) ?? .standard
    }
    return .standard
  }
}
