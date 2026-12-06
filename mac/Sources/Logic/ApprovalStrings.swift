import Foundation

/// Phone approval on this Mac: every string its menu item and window show.
/// Tests/main.swift audits them with the rest (Strings.all, paragraphs).
extension Strings {
  static let phoneApprovalMenu = "Phone approval…"
  static func phoneApprovalWaiting(_ n: Int) -> String { "Phone approval… (\(n) waiting)" }
  static let phoneApprovalTitle = "Phone approval"

  // This Mac
  static let approvalThisMac = "This Mac"
  static let approvalNameLabel = "Name"
  static let approvalAdd = "Add this Mac"
  static let approvalRemove = "Remove from this Mac"
  static let approvalNotAdded = "This Mac can't approve owner changes yet."
  static func approvalAdded(_ name: String, _ shortId: String) -> String { "Added as “\(name)”, key \(shortId)" }
  static func approvalNotOnServer(_ shortId: String) -> String {
    "This Mac has key \(shortId), but this AgentOS doesn't list it. Add it again."
  }
  static let approvalRemovedOnServer = "This Mac was removed in AgentOS. Add it again to make a new key."
  static let approvalOff = "Phone approval is off in this AgentOS (Settings, Labs)."
  static let approvalTestKey = "Test key: only an AgentOS started for testing takes it."
  static let approvalPresence = "Approving asks for Touch ID, your Apple Watch or your login password each time."

  // Which server
  static let approvesForThisMac = "Approves for: AgentOS on this Mac"
  static func approvesFor(_ hub: String) -> String { "Approves for: \(hub)" }
  static let approvalYourServer = "your server"
  static func approvalWaitingForHub(_ hub: String) -> String {
    "Waiting for you to add this Mac in AgentOS on \(hub): Settings, Phone approval."
  }
  static func approvalCompareKey(_ shortId: String) -> String { "This Mac's key: \(shortId). AgentOS shows the same key." }
  static func approvalHubUnreachable(_ hub: String) -> String { "Can't reach \(hub) right now. Try again later." }
  static func approvalHubTooOld(_ hub: String) -> String {
    "AgentOS on \(hub) needs to update before this Mac can approve for it."
  }
  static let approvalUnlockFirst = "Unlock this Mac first, then try again."
  static func approvalOffOn(_ hub: String) -> String { "Phone approval is off in AgentOS on \(hub) (Settings, Labs)." }
  static let approvalKeyTaken = "That key is already another device's. Remove it from this Mac and add it again."

  // Waiting changes
  static let approvalWaitingHeading = "Waiting for approval"
  static let approvalNothingWaiting = "Nothing is waiting."
  static let approvalApprove = "Approve"
  static let approvalDeny = "Deny"
  static func approvalAskedFrom(_ asker: String) -> String { "Asked from \(asker)" }
  static func approvalLeft(_ time: String) -> String { "\(time) left" }
  static let approvalRanOut = "Ran out of time"
  static func approvalServerSays(_ text: String) -> String { "AgentOS describes it as: \(text)" }
  static let approvalUnknownKind = "A change this Mac app doesn't know"
  static let approvalApproved = "Approved"
  static let approvalMismatchRow = "This change doesn't check out, so it can't be approved here. Deny it."
  static let approvalCheckWords = "Check that the page shows the same two words."

  // Notes
  static let approvalAddedNote = "This Mac can now approve owner changes."
  static let approvalAlreadyAdded = "This Mac was already added."
  static let approvalApprovedNote = "Approved. The page that asked goes ahead."
  static let approvalDeniedNote = "Denied. Nothing was changed."
  static let approvalRemovedNote = "Removed from this Mac. Remove it in AgentOS too: Settings, Phone approval."
  static func approvalNeedsOther(_ words: [String]) -> String {
    let pair = words.count == 2 ? " (\(words[0]) \(words[1]))" : ""
    return "Ask first is on, so a phone or Mac already added must approve this one\(pair). Then click Add this Mac again."
  }

  // Problems
  static let approvalNoAnswer = "AgentOS on this Mac isn't answering."
  static let approvalRestarted = "AgentOS restarted. Try again."
  static let approvalSignIn = "Sign in to AgentOS in its window first."
  static let approvalOnlyHere = "AgentOS only takes this from its own window."
  static let approvalExpired = "It ran out of time. Ask again from the page."
  static let approvalAlreadyAnswered = "This change was already answered."
  static let approvalGone = "That change isn't waiting any more."
  static let approvalUnknownKey = "This Mac's key isn't added in this AgentOS."
  static let approvalRevokedKey = "This Mac was removed in AgentOS. Add it again."
  static let approvalBadSignature = "AgentOS didn't accept the signature."
  static let approvalMismatch =
    "This change doesn't check out: what AgentOS asks this Mac to sign isn't what it describes. Nothing was signed."
  static let approvalNoKey = "There is no approval key on this Mac. Add this Mac first."
  static let approvalNoEnclave = "This Mac has no Secure Enclave, so it can't hold an approval key."
  static func approvalCreateFailed(_ why: String) -> String { "Couldn't make the key: \(why)" }
  static func approvalSignFailed(_ why: String) -> String { "Couldn't sign: \(why)" }
  static let approvalCancelled = "Cancelled, nothing was approved."
  static let approvalCheckFailed = "The signature didn't check out on this Mac, so it wasn't sent."
  static let approvalRemoveTitle = "Remove the approval key from this Mac?"
  static let approvalRemoveBody =
    "This Mac will no longer be able to approve. AgentOS keeps listing it until you remove it there too."

  /// For the string audit
  static var approval: [String] {
    [
      phoneApprovalMenu, phoneApprovalWaiting(3), phoneApprovalTitle, approvalThisMac, approvalNameLabel, approvalAdd,
      approvalRemove, approvalNotAdded, approvalAdded("Elmer's Mac Studio", "da16 fcf0 616c"),
      approvalNotOnServer("da16 fcf0 616c"), approvalRemovedOnServer, approvalOff, approvalTestKey, approvalPresence,
      approvalWaitingHeading, approvalNothingWaiting, approvalApprove, approvalDeny,
      approvalAskedFrom("iPhone, AgentOS app"), approvalLeft("1:42"), approvalRanOut,
      approvalServerSays("Merge pull request #286"), approvalUnknownKind, approvalApproved, approvalMismatchRow,
      approvalCheckWords, approvalAddedNote, approvalAlreadyAdded, approvalApprovedNote, approvalDeniedNote,
      approvalRemovedNote, approvalNeedsOther(["pure", "umbrella"]), approvalNoAnswer, approvalRestarted,
      approvalSignIn, approvalOnlyHere, approvalExpired, approvalAlreadyAnswered, approvalGone, approvalUnknownKey,
      approvalRevokedKey, approvalBadSignature, approvalMismatch, approvalNoKey, approvalNoEnclave,
      approvalCreateFailed("no reason was given"), approvalSignFailed("no reason was given"), approvalCancelled,
      approvalCheckFailed, approvalRemoveTitle, approvalRemoveBody, approvesForThisMac, approvesFor("hub.example"),
      approvalYourServer, approvalWaitingForHub("hub.example"), approvalCompareKey("1cf5 8321 4f33"),
      approvalHubUnreachable("hub.example"), approvalHubTooOld("hub.example"), approvalUnlockFirst,
      approvalOffOn("hub.example"), approvalKeyTaken,
    ]
  }
}
