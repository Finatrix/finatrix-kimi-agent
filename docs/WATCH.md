# Watch app (step 3.8)

NEW_FEATURES item 16. Safe-to-spend on the watch face and a quick add, for
Apple Watch (built, v1; in 2.0.0) and Wear OS (built 29 Nov 2026, for the next
release). Read [WIDGETS.md](WIDGETS.md) first: the watch reuses its document and
rules.

## Status

| Piece | State |
| --- | --- |
| TypeScript: context, inbox, de-duplication, hook, tests | Done (`src/tools/lib/watch*.ts`, `src/native/watch.ts`, `src/test/watch*.test.ts`) |
| iPhone side: `WatchBridge`, `FxWatch` plugin | Done, compiles in the app target |
| watchOS app + complication | Done, **compiles** for the watch simulator; never run on a watch or a watchOS simulator (this Mac has no watchOS runtime) |
| Android side: `watch/` in the phone app (`FxWatch` plugin, bridge, listener) | Done, in the debug build; unit tests |
| Wear OS app, tile and complication (`android/wear/`) | Done, debug and R8 release builds, unit tests; run on a Wear OS 6 emulator (29 Nov, results below); **never paired with a phone, never on a real watch** |
| Signing, App Group on the watch ids, Play Wear OS track, store listings | Owner follow-ups, below |

## The rules (same as the widget)

- **No maths on the watch.** The figure is the Expense Tracker's own
  `dailySafeSpend`, worked out by the phone (`buildWidgetPayload`) and printed
  as is. The watch makes only the amount the user types and an id.
- **Hide amounts.** While it is on, the phone's document has no amounts at all
  (`days` is empty), so the watch app shows the mask and has nothing to leak.
- **Complication = lock-screen rule.** A watch face is seen by anyone nearby,
  so the face shows the amount only when the user has turned on "Show the amount
  on the Lock Screen" (decided 24 Nov 2026 for widgets, applied here for the
  same reason). Inside the watch app the home-screen rule applies: a raised
  wrist and a tap is a deliberate look.
- **No new network calls, no secrets.** Everything moves over WatchConnectivity
  (Apple) or the Wearable Data Layer (Wear OS). The watch holds the widget
  document and a list of category names and keys.
- **No second ledger.** A watch expense is saved by `ingestWatchExpenses`
  (`src/tools/lib/watchInbox.ts`) through `saveExpenses` + `recordAudit`, the
  path `logSubscriptionPayment` and the voice actions (3.2) use. That path's
  signature is untouched.

## How it fits together

Both watches use the same TypeScript, the same two documents and the same three
plugin calls (`publish`, `drain`, `ack`). Only the transport differs. This is the
Apple Watch; Wear OS is in its own section below.

```
phone web layer ── publish(WatchContext) ──► FxWatch plugin ──► WatchBridge ── applicationContext ──► watch
                                                                                   (context + acked ids)
watch quick add ── PendingExpense (id made on the watch) ── transferUserInfo ──► WatchBridge inbox (UserDefaults)
phone web layer ◄─ drain() ── FxWatch plugin ◄── inbox          ingestWatchExpenses → ledger
phone web layer ── ack(ids) ──► WatchBridge ── next applicationContext carries acked ids ──► watch drops them
```

### Down: the context (`WatchContext`, v1)

`src/tools/lib/watchData.ts`:

```json
{
  "v": 1, "updatedAt": "2026-11-25T08:30:00.000Z", "symbol": "₹",
  "widget": { "...the WidgetPayload from WIDGETS.md, unchanged..." },
  "categories": [ { "k": "groceries", "l": "Groceries" } ]
}
```

`categories` are spending categories only (never savings or transfers), the
user's most-used first (`frequentCategoryKeys`, the list the Expenses page's
"Recent" shortcut uses), padded from the rest, at most six. Sent by
`applicationContext` with `acked` (ids the phone has saved). On the watch the
`widget` member is stored in the watch's App Group under `fx_widget`, the same
key the iPhone widget reads, so `WidgetPayload.swift` is compiled into both and
the complication uses the same `lockScreen(on:)` rule.

### Up: quick add, queued, no duplicates

1. The user enters an amount (keypad, or dictation shown on the keypad to
   correct) and taps a category.
2. The watch makes `PendingExpense { id: "tx_<uuid>", amount, category, date, at }`,
   stores it in its queue **on disk**, and calls `transferUserInfo`. The system
   delivers it whenever the phone can be reached, in order, even hours later, so
   there is no "phone unreachable" failure to handle.
3. The phone's `WatchBridge` (started in `AppDelegate`, because a watch can wake
   the app with no web layer) stores it in an inbox keyed by id.
4. The web layer (`useWatchSync`) drains the inbox on mount, on every return to
   the foreground and on the `watchExpenses` event, runs `ingestWatchExpenses`,
   and acks the ids.
5. The next context carries those ids as `acked`; the watch drops them from its
   queue. At each launch the watch sends anything still waiting again.

**Idempotent by id.** `ingestWatchExpenses` skips an id already in the ledger or
in `fx_watch_seen` (device-only, 500 newest, outlives a delete, so deleting a
watch entry on the phone never brings it back), and repeats inside one batch.
It validates every field: id shape, amount finite, above zero and under 1e9,
a real date no more than a day ahead and under two years back, a category. A
category that no longer exists is filed under the user's most-used category with
a note rather than lost; an invalid entry is acknowledged (it can never become
valid) and not saved. Open Expenses pages re-read the ledger because the write
is announced with the new `device` origin (`runDeviceApply` in `storage.ts`),
which, unlike `remote`, is still pushed to the cloud.

## Decisions (made under the owner's delegation; each can be reversed)

1. **Both watches, in order.** watchOS shipped first (2.0.0); Wear OS followed
   for the next release.
2. **No standalone watch app.** The watch app needs the phone: it has no network
   and holds no account. First run says "Open FinatriX on your iPhone once".
3. **Amounts typed on the watch are in the home currency, not travel-priced.**
   The Expenses page's quick add prices an entry in the trip's currency while a
   trip is on; the watch does not know the trip. Travel pricing for watch adds is
   a follow-up (it needs the trip's currency sent down and `spendMoney` applied
   in `ingestWatchExpenses`).
4. **"Two taps" is amount, then category.** A keypad is several taps for the
   digits; dictation is one. The category list is ordered by use so the common
   case is one tap.
5. **`transferUserInfo`, not `sendMessage`.** It is queued and survives the app
   closing, which is the requirement; a live path for instant delivery while both
   are awake can be added later without changing the contract.
6. **Complication shows the mask until the lock-screen switch is on** (above).
7. **No new settings screen.** On iPhone the existing "Show the amount on the
   Lock Screen" switch also covers the watch face. Android had no such switch
   (it has no lock-screen widgets), so the same Settings → Widget card now shows
   it there as "Show the amount on your watch face". One device-only key,
   `fx_widget_lock_amounts`.

## Wear OS

`android/wear/`: Kotlin and Compose for Wear OS, `minSdk 30` (Wear OS 3),
application id `co.finatrix.app` and the phone app's signing setup (the Data
Layer only connects apps that match on both). Not standalone.

| Apple Watch | Wear OS |
| --- | --- |
| `applicationContext` | one data item `/fx/context` (`context`, `acked`, `sent`), urgent |
| `transferUserInfo` | one data item `/fx/expense/<id>` per entry; the phone deletes it once saved |
| `WatchBridge` | `app/.../watch/WatchBridge.java` + `WatchListenerService` |
| `FxWatchPlugin.swift` | `app/.../watch/WatchPlugin.java` |
| App Group `fx_widget` | the watch app's `SharedPreferences` (`WatchStore`) |
| `WatchLogic.swift`, `WidgetPayload.swift` | `Logic.kt` |
| Complication | complication (`SHORT_TEXT`, `LONG_TEXT`) **and** a tile |

The item names are in one file compiled into both apps,
`android/shared/java/co/finatrix/app/watch/WatchPaths.java`.

How an entry survives:

- The watch saves it to disk, then puts the data item. The system delivers it
  when the phone can be reached. At each launch the watch puts waiting entries
  again; an identical item is a no-op.
- The phone's listener stores it in an inbox even if no screen is running. Every
  `drain` also reads all expense items the system holds (`sweep`), which covers
  an item that arrived before the phone app was installed or updated.
- An entry the phone has already saved is deleted and re-acknowledged, never
  stored twice. `ingestWatchExpenses` is idempotent by id on top of that.
- The watch reads the context item at every launch, because the system holds it
  even if it arrived before the watch app was installed. If the item is deleted
  (the phone app was uninstalled), the watch forgets the figures.

Choices specific to Wear OS (each can be reversed):

1. **The tile follows the lock-screen rule**, like the complication and like the
   Apple Watch Smart Stack: it stays on screen for anyone nearby to read.
2. **`targetSdk 35`, not 36.** From 36, Wear OS 6 keeps an app visible on the
   dimmed always-on screen as it is, amount included; at 35 the system blurs it
   (seen on the emulator; large digits can still roughly be made out up close, so
   masking in ambient mode would be stricter). 35 is Play's requirement for Wear
   OS (31 Aug 2026 rules). Raising it means first masking the amount there.
3. **A short-text complication never cuts an amount.** Over seven characters it
   prints "Open"; the long-text slot and the tile print it in full.
4. **The keypad fills the screen without scrolling.** The amount on top is the
   button that goes on to categories. A key's touch area is about 41–47 × 33 dp
   on the smallest watch: above WCAG 2.2 AA's 24 px, below the 48 dp Android
   asks for. Every other button is full width. Voice ("Say amount") is on the home
   screen and fills the keypad for correction.
5. **Version codes:** the watch is `1000000 + build number`
   (`-PfxWearBuild`), the phone keeps its small numbers, so they never collide.
   `fxVersionName` is the version users see.
6. **Voice reads English number words and digits**, like the Apple Watch.
7. **Dependencies:** Google's only (Play services Wearable in both apps; Wear
   Compose, Tiles, ProtoLayout, complications, Wear Input and Gson in the watch
   app), plus the Kotlin and Compose compiler Gradle plugins.

## Verify

```sh
npx vitest run src/test/watchData.test.ts src/test/watchInbox.test.ts   # phone side
sh scripts/test-watch-logic.sh                                          # keypad, dictation, queue, ids (Swift, on the Mac)
cd ios/App && xcodebuild -project App.xcodeproj -target FinatriXWatch -sdk watchsimulator \
  -configuration Debug CODE_SIGNING_ALLOWED=NO build                    # watch app + complication compile
```

Wear OS (JDK 21):

```sh
npx vitest run src/test/useWatchSync.test.ts src/test/widgetCard.test.tsx
npm run android:apk                                                     # phone debug APK
scripts/android-build.sh wear-debug                                     # watch unit tests + debug APK
(cd android && ./gradlew :app:testDebugUnitTest)                        # phone inbox rules
```

Build the watch with `-target`, not `-scheme FinatriXWatch`: a scheme build
resolves the Capacitor package for the watch SDK and fails on its xcframeworks.
The iPhone app (`-scheme App`) embeds the watch app and builds as before.

## Owner follow-ups for Apple Watch (not done here; they change Apple account state)

1. **Apple Developer: App IDs.** Register `co.finatrix.app.watchkitapp` and
   `co.finatrix.app.watchkitapp.widget`, and enable the App Groups capability on
   both with `group.co.finatrix.app` (the same group the widget and share
   extension use). Without it the complication cannot read what the watch app
   writes; the app itself still works and the face shows "Open".
2. **Signing.** The new targets use automatic signing with no team set, like the
   other extensions; set the team in Xcode once. `CURRENT_PROJECT_VERSION` and
   `MARKETING_VERSION` match the iPhone app and must be bumped together.
3. **App Store Connect.** The next iPhone build that includes the watch app needs
   Apple Watch screenshots (the listing asks for them once a watch app ships)
   and a mention in the review notes. Not touched here.
4. **Try it on a real watch** (or install a watchOS simulator runtime, a
   multi-GB download): pairing, the first context arriving, the complication
   being added to a face, a quick add reaching the phone, and the same entry
   delivered twice. Also with the phone off: add on the watch, turn the phone
   back on, open the app, see one entry.
## Emulator test, 29 Nov 2026

A small round Wear OS 6 watch (`fx_wear`) and an Android 16 phone with Play
(`fx_play`), guest user, made-up records.

| Checked | Result |
| --- | --- |
| Phone: app starts with `FxWatch`; the watch switch in Settings → Widget | Works |
| Phone: document under each setting | Switch on/off carried; Hide amounts sends no amounts |
| Phone: watch entries placed in the inbox by hand | Two valid ones saved once, an invalid one dropped, both acknowledged; delivered again, nothing added |
| Watch: home, hidden, first run, keypad, categories, save, waiting count, queue after restart | Works; the entry is written to the watch's Data Layer |
| Watch: update and deletion of `/fx/context`, written on the watch by a temporary debug probe | Listener stores it, clears the acknowledged entry, redraws face and tile; deletion forgets the figures |
| Watch: tile (mask, amount, hidden, next day, Add) and short-text complication (picker, mask, amount, hidden, too long, tap) | Works |
| Watch: system text input to keypad, crown scrolling, 1.3 font scale, dimmed screen | Works |

Found and fixed: the app crashed on every clock or time-zone change (a receiver's
context cannot update a tile), and the home title was cut off at large text.

**Pairing was not possible:** the phone reports `MISSING_COMPANION_APP`. The
Wear OS companion app comes from the Play Store, which needs a Google sign-in. So
nothing has crossed from one device to the other, and the phone's
`WatchListenerService` and `sweep` have never run.

Not covered: speech recognition, TalkBack, the long-text complication on a face,
larger watches on a device, signed release builds.

## Owner follow-ups for Wear OS

### Test (before any release)

1. **Real devices are simplest:** an Android phone and a Wear OS 3+ watch paired
   with it. Build both on the same Mac (same debug key), install
   `app-debug.apk` on the phone and `wear-debug.apk` on the watch
   (Developer options → Wireless debugging, then `adb -s <watch> install -r …`).
2. **Or emulators.** `fx_wear` and `fx_play` exist on this Mac. Sign in to a
   Google account on `fx_play`, install the Wear OS companion app from Play, then
   Android Studio → Device Manager → Pair wearable. Run only those two (16 GB).
3. Check, in order:
   - First run: the watch says "Open FinatriX on your phone once"; open the
     phone app on its Expenses or Settings page; the figure and Add appear.
   - Hide amounts on: app, tile and complication show the mask. Off again.
   - Settings → Widget → "Show the amount on your watch face": off shows the
     mask on tile and complication; on shows the amount.
   - Add by keypad and by voice; one entry appears on the phone.
   - Phone off or out of range: add twice, reconnect, open the phone app: two
     entries, once each, and "waiting" clears on the watch.
   - Phone app swiped away: add on the watch, open the app, one entry.
   - Tile: add it, tap Add (opens the keypad). Complication: add both types to a
     face; check an amount over seven characters.
   - Screens on a small round watch (192 dp): keypad corners, long category
     names, large font size, TalkBack, swipe back, crown scrolling, the dimmed
     screen (blurred on Wear OS 6).

### Release on Play (next release, not 2.0.0)

1. Play Console → the existing FinatriX app → **Test and release → Setup →
   Advanced settings → Form factors → Add Wear OS**, and accept the review
   terms.
2. Build with the upload key (`android/keystore.properties`, as for the phone):
   `scripts/android-build.sh wear-release 1 <versionName>`. Raise the first
   number on every watch upload.
3. Upload `wear-release.aab` to a **Wear OS** track (internal testing first).
   Wear releases are separate from phone releases and reviewed against the Wear
   quality guidelines.
4. Release the phone app that contains `FxWatch` at the same time or earlier: a
   watch app without it only ever says "open FinatriX on your phone".
5. Store listing: at least one square Wear screenshot (round screen, no device
   frame), and mention the watch app in the description.
6. Review **Data safety** and the privacy policy: the safe-to-spend figure and
   category names go to the user's own watch through Google Play services, which
   may relay them (encrypted) when the two are not in Bluetooth range.

## Not done, and why it is not a gap in v1

- Travel-mode pricing for watch adds (decision 3).
- Watch-side edit or undo of an entry already sent: edit it in the app.
- Wear OS: a rotary-driven amount picker, and ambient-mode masking (needed only
  to raise `targetSdk`).
- A live (`sendMessage`) fast path; the queued path is correct but can take a few
  seconds to minutes depending on the system.
- Rendering the watch screens: only compiled, not seen.
