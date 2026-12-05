import Foundation
import BackgroundTasks
import NumoriMailCore

/// Checking for new mail while the app is not open, with iOS's background app
/// refresh: iOS decides when (often, for an app used often; rarely, or not at
/// all, when Low Power Mode is on or background refresh is off). The Rust core
/// signs in to each IMAP inbox in the app's snapshot and reports what is new
/// (mail-core/src/background.rs); this posts the notifications.
///
/// Items (SecureStore, in the Keychain):
///   snapshot  what to check, written by the app (setBackgroundChecks)
///   claims    message keys already announced, by the app or by this
///   updates   what the app should learn: refresh tokens a provider rotated
public enum Background {
    /// Also in Info.plist, BGTaskSchedulerPermittedIdentifiers.
    public static let taskIdentifier = "mail.numori.app.check"
    private static let interval: TimeInterval = 15 * 60
    private static let remember = 500
    private static let lock = NSLock()

    private final class Silent: MailEvents, @unchecked Sendable {
        func onEvent(payload: String) {}
    }

    /// Call from `application(_:didFinishLaunchingWithOptions:)`: iOS requires
    /// background tasks to be registered before launching finishes.
    public static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            let work = Task {
                _ = await run(core: nil)
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = {
                work.cancel()
                task.setTaskCompleted(success: false)
            }
        }
    }

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: interval)
        try? BGTaskScheduler.shared.submit(request)
    }

    private static func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    /// Store the app's snapshot (nil: nothing to check), and ask for, or stop, the refreshes.
    static func setSnapshot(_ snapshot: String?, core: MailCore) {
        guard let snapshot else {
            locked { SecureStore.delete("snapshot") }
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskIdentifier)
            return
        }
        locked {
            let merged = core.backgroundMerge(old: SecureStore.read("snapshot") ?? "{}", new: snapshot)
            SecureStore.write("snapshot", merged)
        }
        schedule()
    }

    /// Of these keys, the ones nobody announced yet; they are now claimed.
    static func claim(_ keys: [String]) -> [String] {
        locked {
            var known = (SecureStore.read("claims").flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String]) ?? []
            var fresh: [String] = []
            for key in keys where !known.contains(key) && !fresh.contains(key) { fresh.append(key) }
            known.append(contentsOf: fresh)
            let kept = Array(known.suffix(remember))
            if let data = try? JSONSerialization.data(withJSONObject: kept) {
                SecureStore.write("claims", String(decoding: data, as: UTF8.self))
            }
            return fresh
        }
    }

    /// What the app should learn (`{ credentials: [{ accountId, auth }] }`), once.
    static func takeUpdates() -> String {
        locked {
            let updates = SecureStore.read("updates") ?? #"{"credentials":[]}"#
            SecureStore.delete("updates")
            return updates
        }
    }

    private static func addCredentials(_ list: [[String: Any]]) {
        guard !list.isEmpty else { return }
        let current = SecureStore.read("updates").flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any]
        var credentials = (current?["credentials"] as? [[String: Any]]) ?? []
        for item in list {
            credentials.removeAll { ($0["accountId"] as? String) == (item["accountId"] as? String) }
            credentials.append(item)
        }
        if let data = try? JSONSerialization.data(withJSONObject: ["credentials": credentials]) {
            SecureStore.write("updates", String(decoding: data, as: UTF8.self))
        }
    }

    /// One check of every account. Returns the core's result (for the app's "check now").
    @discardableResult
    static func run(core: MailCore?) async -> String {
        guard let snapshot = locked({ SecureStore.read("snapshot") }) else { return #"{"notifications":[],"errors":[]}"# }
        let core = core ?? MailCore(events: Silent())
        let text = await core.backgroundRun(snapshot: snapshot)
        guard let result = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return text }
        let updated = result["snapshot"] as? [String: Any]
        locked {
            if let updated, let data = try? JSONSerialization.data(withJSONObject: updated) {
                // The app may have written a new snapshot meanwhile: merge,
                // keeping the inbox positions this check reached.
                let current = SecureStore.read("snapshot") ?? String(decoding: data, as: UTF8.self)
                SecureStore.write("snapshot", core.backgroundMerge(old: String(decoding: data, as: UTF8.self), new: current))
            }
            addCredentials(((result["updates"] as? [String: Any])?["credentials"] as? [[String: Any]]) ?? [])
        }
        for case let n as [String: Any] in (result["notifications"] as? [Any]) ?? [] {
            let keys = (n["keys"] as? [String]) ?? []
            if !keys.isEmpty && claim(keys).isEmpty { continue }
            guard let id = n["id"] as? String, let title = n["title"] as? String, let url = n["url"] as? String else { continue }
            await Notifier.show(id: id, title: title, body: (n["body"] as? String) ?? "", url: url, group: n["accountId"] as? String)
        }
        return text
    }
}
