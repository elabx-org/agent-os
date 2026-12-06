import UIKit
import UserNotifications

/// Push notifications: asks once, registers with APNs, and opens the session
/// (or Needs you) a tapped notification is about. The server sends them (lib/push in the web app).
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let model = AppModel()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        #if DEBUG
        ApprovalSelfCheck.run()
        #endif
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async { application.registerForRemoteNotifications() }
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        model.setPushToken(deviceToken)
    }

    /// Without the Push Notifications capability in the signing profile; ntfy still works
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        print("Push registration failed: \(error.localizedDescription)")
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    /// A session's notification opens that session; a background agent's
    /// (no sessionId) opens Needs you
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let info = response.notification.request.content.userInfo
        let id = info["sessionId"] as? String
        // The linked machine it runs on, or "hub"; unset from older servers
        let machine = info["machineId"] as? String
        // Phone approval: the change waiting for this iPhone
        let approvalId = info["approvalId"] as? String
        await MainActor.run {
            if let approvalId {
                model.approval.open(id: approvalId)
            } else if let id {
                model.openSession(id, machine: machine)
            } else {
                model.openNav("inbox")
            }
        }
    }
}
