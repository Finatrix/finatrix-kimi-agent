import Capacitor
import UIKit
import os

private let sheetLog = Logger(subsystem: "co.finatrix.app", category: "ShareSheet")

/**
 Presents FinatriX's system sheets (Save to Files for exports, the share sheet
 for links) and makes every attempt end in exactly one answer.

 Before 2.0.1 a sheet was presented straight from the bridge view controller
 and nothing checked that it appeared. On the owner's iPhone no sheet ever
 showed and nothing was said (M35). In the Simulator the same code does show
 the sheet, so the device cause is still unconfirmed. This presenter removes
 every assumption the old path made, and says in the device log which one
 failed: look for `FxShareSheet` lines in Xcode's console.

  - the presenter is the top of the presentation chain, starting from the web
    view's own controller, or from the key window of the foreground scene
    when that controller is not on screen;
  - a sheet still being dismissed is waited for (up to 3 s), not refused;
  - a presentation UIKit silently refuses is detected and rejected.
 */
enum FxSheetPresenter {
    private static let retryDelay: TimeInterval = 0.15
    private static let maxAttempts = 20

    static func topViewController(from bridge: CAPBridgeProtocol?) -> UIViewController? {
        var base: UIViewController?
        if let bridged = bridge?.viewController, bridged.viewIfLoaded?.window != nil {
            base = bridged
        } else {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let scene = scenes.first { $0.activationState == .foregroundActive }
                ?? scenes.first { $0.activationState == .foregroundInactive }
            let window = scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first { !$0.isHidden }
            base = window?.rootViewController
            sheetLog.error("FxShareSheet: bridge view controller is not in a window; using \(String(describing: base.map { type(of: $0) }), privacy: .public)")
        }
        guard var top = base else { return nil }
        while let next = top.presentedViewController, !next.isBeingDismissed {
            top = next
        }
        return top
    }

    /// Main thread only. `done` runs once, with nil when the sheet is on screen.
    static func present(_ sheet: UIViewController, label: String, bridge: CAPBridgeProtocol?,
                        attempt: Int = 0, done: @escaping (String?) -> Void) {
        let retry = { (reason: String) in
            guard attempt < maxAttempts else {
                sheetLog.error("FxShareSheet: \(label, privacy: .public) not shown: \(reason, privacy: .public)")
                done(reason)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + retryDelay) {
                present(sheet, label: label, bridge: bridge, attempt: attempt + 1, done: done)
            }
        }
        guard let top = topViewController(from: bridge) else {
            retry("no view controller on screen")
            return
        }
        if top.presentedViewController != nil || top.isBeingPresented || top.isBeingDismissed {
            retry("\(type(of: top)) is still busy with another sheet")
            return
        }
        guard let view = top.viewIfLoaded, view.window != nil else {
            retry("\(type(of: top)) is not in a window")
            return
        }
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        top.present(sheet, animated: true) {
            sheetLog.info("FxShareSheet: \(label, privacy: .public) shown from \(String(describing: type(of: top)), privacy: .public)")
        }
        if sheet.presentingViewController != nil || sheet.isBeingPresented {
            done(nil)
            return
        }
        // UIKit refuses some presentations with only a console warning. Give a
        // deferred one a moment, then report it rather than wait forever.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            if sheet.presentingViewController != nil || sheet.isBeingPresented {
                done(nil)
            } else {
                sheetLog.error("FxShareSheet: \(label, privacy: .public) refused by UIKit from \(String(describing: type(of: top)), privacy: .public)")
                done("the system did not show the sheet")
            }
        }
    }
}

/**
 Shares a private, temporary export through the system's Save to Files sheet,
 shares a link through the share sheet, and copies text to the clipboard.
 Every call settles: a closed sheet is `saved/shared: false`, a sheet that
 could not be shown is a rejection with a message the page can show.
 */
@objc(FileExportPlugin)
public class FileExportPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FileExportPlugin"
    public let jsName = "FxFileExport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copyText", returnType: CAPPluginReturnPromise)
    ]
    private var sheetPending = false

    @objc public func saveFile(_ call: CAPPluginCall) {
        guard let encoded = call.getString("data"),
              let filename = call.getString("filename"),
              !filename.isEmpty, filename != ".", filename != "..",
              !filename.contains("/"), !filename.contains("\\") else {
            call.reject("Invalid export file.")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !self.sheetPending else {
                call.reject("Finish the current sheet before starting another export.")
                return
            }
            self.sheetPending = true
            let directory = FileManager.default.temporaryDirectory
                .appendingPathComponent("finatrix-export-\(UUID().uuidString)", isDirectory: true)
            let file = directory.appendingPathComponent(filename, isDirectory: false)
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    guard let data = Data(base64Encoded: encoded) else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                    try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                } catch {
                    try? FileManager.default.removeItem(at: directory)
                    sheetLog.error("FxShareSheet: export file not written: \(error.localizedDescription, privacy: .public)")
                    DispatchQueue.main.async {
                        self.sheetPending = false
                        call.reject("Could not prepare the file. Please try again.")
                    }
                    return
                }
                DispatchQueue.main.async {
                    let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                    self.run(sheet, label: "export", call: call,
                             failure: "The save sheet could not open. Please try again.",
                             cleanup: { try? FileManager.default.removeItem(at: directory) },
                             answer: { ["saved": $0] })
                }
            }
        }
    }

    /// A link through the share sheet. The page's copy fallback covers a rejection.
    @objc public func shareText(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let link = call.getString("url").flatMap(URL.init(string:))
        let items: [Any] = [text].filter { !$0.isEmpty } + (link.map { [$0] } ?? [])
        guard !items.isEmpty else {
            call.reject("Nothing to share.")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard !self.sheetPending else {
                call.reject("Finish the current sheet before sharing.")
                return
            }
            self.sheetPending = true
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            if let title = call.getString("title") { sheet.setValue(title, forKey: "subject") }
            self.run(sheet, label: "share", call: call,
                     failure: "The share sheet could not open.",
                     cleanup: {}, answer: { ["shared": $0] })
        }
    }

    /// The system pasteboard needs no page gesture; WKWebView's Clipboard API does.
    @objc public func copyText(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty else {
            call.reject("Nothing to copy.")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve()
        }
    }

    /// Main thread. Settles `call` exactly once and always frees the sheet slot.
    private func run(_ sheet: UIActivityViewController, label: String, call: CAPPluginCall,
                     failure: String, cleanup: @escaping () -> Void,
                     answer: @escaping (Bool) -> [String: Any]) {
        var settled = false
        let settle = { [weak self] (result: Result<Bool, Error>?) in
            guard !settled else { return }
            settled = true
            self?.sheetPending = false
            cleanup()
            switch result {
            case .success(let done): call.resolve(answer(done))
            case .failure: call.reject("Could not save or share. Please try again.")
            case nil: call.reject(failure)
            }
        }
        sheet.completionWithItemsHandler = { activity, completed, _, error in
            if let error {
                sheetLog.error("FxShareSheet: \(label, privacy: .public) failed in \(activity?.rawValue ?? "sheet", privacy: .public): \(error.localizedDescription, privacy: .public)")
                settle(.failure(error))
            } else if completed || activity == nil {
                sheetLog.info("FxShareSheet: \(label, privacy: .public) closed, completed=\(completed, privacy: .public)")
                settle(.success(completed))
            } else {
                // An activity was cancelled; iOS may keep the sheet open for
                // another choice. Answer only once the sheet has gone.
                func settleOnceGone(_ checks: Int) {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        if sheet.presentingViewController == nil {
                            settle(.success(false))
                        } else if sheet.isBeingDismissed && checks < 10 {
                            settleOnceGone(checks + 1)
                        }
                        // Still open: its next close calls this handler again.
                    }
                }
                settleOnceGone(0)
            }
        }
        FxSheetPresenter.present(sheet, label: label, bridge: bridge) { problem in
            if problem != nil { settle(nil) }
        }
    }
}
