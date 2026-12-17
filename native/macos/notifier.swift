// GitMetrics' notifications on macOS: shown under its own name and icon through UserNotifications,
// and a click opens the page they're about.
//
// The server assembles this into a small app in its data folder (GitMetrics.app, with no Dock icon)
// and runs its executable:
//
//   gitmetrics-notifier status          prints authorized, denied, not-determined or silenced
//   gitmetrics-notifier authorize       asks once, then prints as status does
//   gitmetrics-notifier show <json>     [{"id","title","body","url"}...]: shows them, prints status;
//                                       never asks: not allowed yet, it shows nothing
//
// macOS opens the app again, with no arguments, when one of its notifications is clicked: the
// click comes to the delegate, which opens the page and ends.

import AppKit
import UserNotifications

struct Item: Decodable {
  let id: String
  let title: String
  let body: String
  let url: String
}

final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  private let center = UNUserNotificationCenter.current()
  private let arguments = Array(CommandLine.arguments.dropFirst())

  func applicationWillFinishLaunching(_ notification: Notification) {
    // Before launching ends, so a click that opened the app is handed to it.
    center.delegate = self
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    switch arguments.first {
    case "status":
      report()
    case "authorize":
      authorize { self.report() }
    case "show":
      show(arguments.count > 1 ? arguments[1] : "[]")
    default:
      // Opened for a click: it comes to the delegate. Nothing else to do, so it ends soon after.
      DispatchQueue.main.asyncAfter(deadline: .now() + 10) { NSApp.terminate(nil) }
    }
  }

  private func finish(_ line: String, code: Int32 = 0) {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    exit(code)
  }

  private func word(_ settings: UNNotificationSettings) -> String {
    switch settings.authorizationStatus {
    case .notDetermined: return "not-determined"
    case .denied: return "denied"
    default: return settings.alertSetting == .enabled ? "authorized" : "silenced"
    }
  }

  private func report() {
    center.getNotificationSettings { settings in
      DispatchQueue.main.async { self.finish(self.word(settings)) }
    }
  }

  private func authorize(then: @escaping () -> Void) {
    center.requestAuthorization(options: [.alert, .sound]) { _, _ in
      DispatchQueue.main.async { then() }
    }
  }

  private func show(_ json: String) {
    guard let data = json.data(using: .utf8), let items = try? JSONDecoder().decode([Item].self, from: data) else {
      return finish("invalid", code: 2)
    }
    // Only turning them on in Settings asks: a check in the background never brings up the question.
    center.getNotificationSettings { settings in
      let allowed = [.authorized, .provisional].contains(settings.authorizationStatus)
      DispatchQueue.main.async {
        if allowed { self.post(items) } else { self.finish(self.word(settings)) }
      }
    }
  }

  private func post(_ items: [Item]) {
    let group = DispatchGroup()
    for item in items {
      let content = UNMutableNotificationContent()
      content.title = item.title
      content.body = item.body
      content.sound = .default
      content.userInfo = ["url": item.url]
      group.enter()
      center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: nil)) { _ in group.leave() }
    }
    group.notify(queue: .main) { self.report() }
  }

  // Shown even if the app happens to be in front while it posts.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
      let link = response.notification.request.content.userInfo["url"] as? String,
      let url = URL(string: link), url.scheme == "http" || url.scheme == "https"
    {
      NSWorkspace.shared.open(url)
    }
    completionHandler()
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { NSApp.terminate(nil) }
  }
}

let app = NSApplication.shared
let notifier = Notifier()
app.delegate = notifier
app.setActivationPolicy(.accessory)
app.run()
