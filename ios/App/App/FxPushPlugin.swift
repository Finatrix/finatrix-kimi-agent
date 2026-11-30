import Capacitor
import Foundation

/**
 `FxPush` (src/native/push.ts): says whether this build can receive group
 notifications. True only when `FxPushEnabled` in Info.plist is true, which the
 owner sets together with the `aps-environment` entitlement (docs/PUSH.md). An
 app cannot read its own entitlements, hence the second switch. The Android twin
 is `PushStatusPlugin.java`.
 */
@objc(FxPushPlugin)
public class FxPushPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FxPushPlugin"
    public let jsName = "FxPush"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    @objc func status(_ call: CAPPluginCall) {
        let enabled = Bundle.main.object(forInfoDictionaryKey: "FxPushEnabled") as? Bool ?? false
        call.resolve(["configured": enabled])
    }
}
