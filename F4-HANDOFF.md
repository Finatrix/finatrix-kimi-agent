# F4 "Track expenses only" — handoff (WIP, branch r201/trackonly)

## Decisions
- Setting key `fx_budget_link` = `{ mode: 'linked' | 'track', at: ISO }`, default linked. Lib: `src/tools/lib/budgetLink.ts` (`budgetLinked()` reads storage every call, no cache; `useBudgetLinked()`, `setBudgetLinked()`).
- Synced: added to `SYNC_KEYS` (cloudSync.ts). syncMerge rule `mergeBudgetLink` in `lib/syncMerge.ts`: later `at` wins, tie keeps cloud; delete-all still removes it. Backup restore validates it and labels it (EXTRA_LABEL, not KEY_LABEL, so it doesn't count as finance data).
- Switch: `src/tools/ui/BudgetLinkSwitch.tsx`, radiogroup ("Expense Tracker") under the ExpensePage PageHead; arrow keys; note line is `aria-live="polite"` (not role=status, which collided with the undo toast).
- Display only: all figures computed as before; budget parts are hidden.

## Done
- ExpensePage track-only hides: Monthly budget, Remaining/Over/Set a budget, Budget used (replaced by Average a day + Entries), Daily safe spend, Month score, Budget warnings, CategoryBudgetsCard, N/W/S % / "of" / bars, free-to-spend metrics (CommitmentsCard gets null), budget-pace insight (budget 0 to generateInsights), WalletDock, explainer budget row, forecast budget verdict (`showBudget`), BudgetTimeline budget line/legend/verdict (`hideBudget`, title "Spending timeline"), PageHead copy. Export: budget 0, no category budgets, `trackOnly` drops PDF budget cards (exporters.ts).
- Home (dashboard.ts/DashboardPage): `budgetLinked`, `monthlySpending` fields; "Income"/"Spending" tiles, no planned-savings insights/tips, no /tools/budget recommendations, no "Plan your budget" setup card.
- Notifications: no savings-strong. Reminders: weekly body without "budget" (+ re-plan on key change). Widget/watch: `trackOnly` → no days, noBudget false.
- AI: `src/tools/ai/trackOnly.ts` (withoutBudget, snapshotJson strips budget keys, focusWithoutBudget); wired in assistant.ts and prompts.ts buildUserMessage (system prompt untouched); briefing skips "Set a spending plan".
- Onboarding: new optional step 3 of 5 "How should your Expense Tracker work?" (native radios); written only if changed from current; Skip keeps current.

## Tests
- New: `src/test/budgetLink.test.ts` (18) and `src/test/budgetLink.ui.test.tsx` (9) — pass.
- Existing related suites (29 files, 452 tests) passed before the final tweaks; tsc + eslint clean at that point. Not re-run after the last edits.

## Left
- Update `e2e/finance-upgrade.spec.ts` "repeating onboarding" (needs one more Continue for the new step).
- New Playwright spec (iPhone 15 + Pixel 7): switch to track-only, budget UI gone, totals remain, reload persists. Run expense, compact-tools, setup-continue, finance-upgrade specs on ios-webkit/mobile/chromium via scratch pw config, port 4495.
- Re-run tsc/eslint/related vitest; review diff; phone-width check of the switch at 320px.
- Minor/optional: tour step "kpis"/"pacing" copy in track mode; TransactionList empty-state copy mentions budget health; native widget could show a spending figure instead of "open the app".
