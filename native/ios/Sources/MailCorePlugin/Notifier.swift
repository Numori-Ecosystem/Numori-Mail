import Foundation
import Capacitor
import UserNotifications

/// New-mail notifications, posted on the device (nothing comes from a
/// server). The app decides what they say; a tap opens the app at
/// `mail.numori.app://open?…`, handed to the page as an opened URL, which it
/// turns into the message or inbox. The background check posts through here
/// too.
final class Notifier: NSObject, NotificationHandlerProtocol {
    static let shared = Notifier()

    static func state() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "granted"
        case .notDetermined: return "prompt"
        default: return "denied"
        }
    }

    static func request() async -> String {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        return await state()
    }

    /// False when notifications are not allowed.
    @discardableResult
    static func show(id: String, title: String, body: String, url: String, group: String?) async -> Bool {
        guard await state() == "granted" else { return false }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = ["url": url]
        if let group { content.threadIdentifier = group }
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        do {
            try await UNUserNotificationCenter.current().add(request)
            return true
        } catch {
            return false
        }
    }

    // MARK: NotificationHandlerProtocol (Capacitor's notification router)

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func didReceive(response: UNNotificationResponse) {
        guard let text = response.notification.request.content.userInfo["url"] as? String,
              text.hasPrefix("mail.numori.app://open?"),
              let url = URL(string: text) else { return }
        // As if the system had opened the app with the link: the App plugin
        // hands it to the page (appUrlOpen), and keeps it for a page that is
        // still loading after a cold start.
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .capacitorOpenURL, object: ["url": url as NSURL, "options": [:]])
        }
    }
}
