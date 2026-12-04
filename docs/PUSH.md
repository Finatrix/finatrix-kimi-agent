# Group notifications (push)

When another member adds an expense, a split, a settle-up or a goal saving, your phone can show a notification. Android uses Firebase Cloud Messaging (FCM); iPhone uses Apple's push service (APNs). The website has no push.

**It is built and switched off.** It turns on only after the [owner steps](#switching-it-on) below.

## While it is off

| Layer | Switched off by | What happens |
| --- | --- | --- |
| Android app | no `android/app/google-services.json` | `FxPush.status()` says no. Nothing registers, so Firebase is never asked (asking without it crashes the app). No switch is shown. The build succeeds. |
| iPhone app | `FxPushEnabled` is false in `Info.plist`, and no `aps-environment` entitlement | The same. Signing is unchanged. |
| Server function `group-push` | missing secrets, missing migration or no schedule | Answers "off" to the app and sends nothing. |
| Database | no phone registered | The queue stays empty. |

## How it works

1. A person opens **Groups** in the app and ticks **Tell me about group activity** (shown only when the app and the server both say yes). The phone asks for permission, gets a token and stores it with `register_push_device`.
2. A trigger puts each new expense, split, settlement or goal saving into `push_outbox` (ids only), but only when another current member has a phone registered. A failure here never stops the record saving.
3. Each minute, pg_cron (`supabase/push_schedule.sql`) calls the `group-push` edge function, only if something is waiting.
4. The function takes the queue (`claim_group_push`), writes one notification per phone and sends it. Tokens that Apple or Google report as gone are deleted. A failed send is not retried.
5. A tap opens that group (`/tools/groups?g=…`).

**Privacy by default.** A notification says only "New expense in one of your groups." No names, amounts or group names, unless that person also ticks **Show names and amounts**. For a phone without it, the database doesn't even give those fields to the function.

**Who is told.** Current members except the person who did it. Edits and deletes are not announced. Something deleted before it is sent is not announced. Anything over an hour old is dropped.

**Turning it off.** The same switch. Signing out also stops it: the server forgets a phone as soon as the sign-in that registered it ends (the minute schedule, and again before every send), and the app releases its token the next time it sees no one signed in. Deleting the account removes its phones.

**Not shown while the app is open.** The Groups screen already updates live.

## Files

| Part | Where |
| --- | --- |
| Tables, triggers, functions | `supabase/migrations/20261129000100_group_push.sql` |
| Schedule (run by hand) | `supabase/push_schedule.sql` |
| Edge function | `supabase/functions/group-push/` |
| Client | `src/lib/groupPush.ts`, `src/lib/groupPushDevice.ts`, `src/native/push.ts`, `src/native/PushSync.tsx`, `src/tools/ui/groups/PushCard.tsx` |
| Native | `PushStatusPlugin.java`, `FxPushPlugin.swift`, `AppDelegate.swift` |
| Tests | `deno run --node-modules-dir=none --no-lock -A supabase/functions/_e2e/push.ts` (real Postgres, mocked Google and Apple), `supabase/functions/group-push/push.test.ts`, `src/test/groupPush.test.tsx` |

## Switching it on

Do these in order, after this feature is merged to `main` (the merge deploys `group-push`, switched off). Steps 1–4 are in consoles only you can use.

1. **Firebase project.** At console.firebase.google.com create a project (say no to Google Analytics). Add an Android app with package name `co.finatrix.app`. Download `google-services.json` and save it as `android/app/google-services.json` on the machine that builds releases. Git ignores it; keep a copy with the upload keystore.
2. **Firebase server key.** Project settings → Service accounts → **Generate new private key**. Under Cloud Messaging, check that **Firebase Cloud Messaging API (V1)** is enabled. Keep this JSON file out of the repository.
3. **Apple capability.** developer.apple.com → Identifiers → `co.finatrix.app` → tick **Push Notifications** → Save.
4. **Apple key.** Keys → **+** → tick **Apple Push Notifications service (APNs)**, for both Sandbox and Production. Download the `.p8` (only possible once) and note its Key ID and your Team ID.
5. **Privacy first.** Publish the [privacy page wording](#privacy-page) on finatrix.co before any build with push reaches people.
6. **Database.** Check that only this migration is pending, then apply it:

   ```bash
   supabase db push --dry-run </dev/null
   ```

   It must name `20261129000100_group_push.sql` and nothing you haven't approved. Since 4 Dec 2026 the four 2.0.1 migrations (`20261203…`) are already applied, so this older one counts as out of order: the CLI asks for `--include-all` (the dry run says so). Then:

   ```bash
   supabase db push --include-all --yes </dev/null
   ```

7. **Prove it on production.** Run `supabase/probes/group_push_probe.sql` through the Management API SQL endpoint with `read_only: false`. Every check in `RESULT` must be `"ok": true`. It rolls itself back and sends nothing.
8. **Function secrets.** Make a random secret and keep it for step 9:

   ```bash
   openssl rand -hex 32
   ```

   Set it and the keys (replace the paths and ids):

   ```bash
   supabase secrets set GROUP_PUSH_SECRET=PASTE_THE_RANDOM_VALUE
   ```

   ```bash
   supabase secrets set FCM_SERVICE_ACCOUNT="$(cat /path/to/firebase-service-account.json)"
   ```

   ```bash
   supabase secrets set APNS_KEY_ID=KEY_ID APNS_TEAM_ID=TEAM_ID APNS_PRIVATE_KEY="$(cat /path/to/AuthKey_KEY_ID.p8)"
   ```

9. **Vault secrets.** In the Supabase SQL editor, with your project ref and the value from step 8:

   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/group-push', 'group_push_url');
   select vault.create_secret('<the GROUP_PUSH_SECRET value>', 'group_push_secret');
   ```

10. **Schedule.** Run the contents of `supabase/push_schedule.sql` in the SQL editor.
11. **Guard the tables.** In a pull request, add `'push_devices'` and `'push_outbox'` to `REQUIRED_RELATIONS` in `scripts/verify-deployment.mjs`, and delete the "leaves SQL to the owner" assertion about `push_devices` in `src/test/groupPush.test.tsx`.
12. **iPhone build settings.** In the same pull request:
    - add to `ios/App/App/App.entitlements` (Xcode switches it to production when you export for the store):

      ```xml
      <key>aps-environment</key>
      <string>development</string>
      ```

    - set `FxPushEnabled` to `<true/>` in `ios/App/App/Info.plist`;
    - add the [privacy manifest entry](#app-store) to `ios/App/App/PrivacyInfo.xcprivacy`.
13. **Build and test on real phones** (a new version; push cannot reach builds already in the stores). With two accounts in one group, check on Android and on iPhone:
    - the switch appears on Groups, and turning it on asks for permission;
    - an expense added on the other phone arrives within about a minute, saying nothing private;
    - with **Show names and amounts**, it names the person and the amount;
    - tapping it opens the group, both with the app closed and in the background;
    - after turning it off, and after signing out, nothing arrives;
    - with the phone hiding sensitive notification content, the lock screen shows none.
14. **Store forms.** Update [Play Data safety](#play-data-safety) and [App Store privacy](#app-store) before submitting those builds.

**To switch it off again:** `select cron.unschedule('group-push');` in the SQL editor. The app stops offering it, and nothing is sent.

**If nothing arrives:** `select status_code, content from net._http_response order by created desc limit 5;` shows the function's answers, and the `group-push` logs show counts of sent, failed and removed. Neither holds a token, name or amount.

## Wording for the privacy page and the stores

### Privacy page

Under **Groups**:

> **Group notifications (optional).** If you turn on notifications for group activity in the Android or iPhone app, we store a push token (an identifier your phone's notification service gives the app) with your account, along with your choice about showing details. When another member adds an expense, split, settle-up or goal saving, we send a notification to your phone through Google's Firebase Cloud Messaging (Android) or Apple Push Notification service (iPhone). Unless you turn on "Show names and amounts", it only says that there is something new. With that on, the notification includes the group's name, members' names, the amount and, for a savings goal, the goal's name, and passes through Google or Apple to reach your phone. You can turn notifications off on the Groups screen at any time. Signing out or deleting your account removes the token. Notifications waiting to be sent are held for at most one hour.

In the list of processors, add:

> **Google** (Firebase Cloud Messaging) and **Apple** (Apple Push Notification service), which deliver the group notifications you turn on.

### Play Data safety

| Data type | Collected | Shared | Optional | Purpose |
| --- | --- | --- | --- | --- |
| Device or other IDs (push token, Firebase installation ID) | Yes, only when notifications are turned on | No (Google delivers it as a service provider) | Yes | App functionality |

Name and financial information are already declared. Delivering them in a notification the person asked for is processing by a service provider, not sharing; confirm that reading with your legal reviewer. Encrypted in transit: yes. Deletion: turning notifications off, signing out or deleting the account.

### App Store

App Privacy label: add **Identifiers → Device ID**, linked to the user, not used for tracking, purpose App Functionality. Update the "Device ID" paragraph in `docs/APP_STORE_SUBMISSION.md` to match. Privacy manifest entry, inside `NSPrivacyCollectedDataTypes`:

```xml
<dict>
	<key>NSPrivacyCollectedDataType</key>
	<string>NSPrivacyCollectedDataTypeDeviceID</string>
	<key>NSPrivacyCollectedDataTypeLinked</key>
	<true/>
	<key>NSPrivacyCollectedDataTypeTracking</key>
	<false/>
	<key>NSPrivacyCollectedDataTypePurposes</key>
	<array>
		<string>NSPrivacyCollectedDataTypePurposeAppFunctionality</string>
	</array>
</dict>
```

Review note for Apple:

> Push notifications are optional and off until the person turns them on from the Groups screen. They announce activity by other members of a group the person belongs to. By default they contain no names or amounts. They are never used for marketing.

## Before it is switched on

- An iPhone build uploaded now may draw Apple's "Missing Push Notification Entitlement" email (ITMS-90078), because the push plugin is compiled in. It is a warning, and ends with step 12.
- The Android app now includes Firebase Messaging, which adds the install-time permissions `WAKE_LOCK`, `ACCESS_NETWORK_STATE` and `com.google.android.c2dm.permission.RECEIVE`. Without `google-services.json` it never starts.
