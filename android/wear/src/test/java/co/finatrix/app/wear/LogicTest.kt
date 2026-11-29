package co.finatrix.app.wear

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The checks the Apple Watch app runs on its twin
 * (ios/App/FinatriXWatch/LogicTests/main.swift), plus the reading rules of the
 * phone's document: what each surface may show.
 */
class LogicTest {
    private val day = LocalDate.of(2026, 3, 15)

    private fun doc(
        hidden: Boolean = false,
        lockScreen: Boolean = false,
        noBudget: Boolean = false,
        days: String = """[{"date":"2026-03-15","amount":1240,"text":"₹1,240"}]""",
    ) = """{"v":1,"updatedAt":"x","hidden":$hidden,"lockScreenAmounts":$lockScreen,"mask":"₹ ••••",""" +
        """"noBudget":$noBudget,"currency":"INR","days":$days}"""

    private fun context(widget: String = doc()) = WatchContext.parse(
        """{"v":1,"updatedAt":"x","symbol":"₹","widget":$widget,""" +
            """"categories":[{"k":"groceries","l":"Groceries"}]}""",
    )

    private fun shared(name: String) = javaClass.getResource("/$name")!!.readText().trim()

    /** Both files are also checked by the phone's tests (watchData / watchInbox .test.ts). */
    @Test fun readsTheDocumentThePhoneWrites() {
        val c = WatchContext.parse(shared("watch-context.json"))!!
        assertEquals("₹", c.symbol)
        assertEquals(6, c.categories.size)
        assertEquals("groceries", c.categories.first().k)
        assertEquals(Shown.Amount("₹3"), homeShown(c, day))
        assertEquals(Shown.Hidden("₹ ••••"), glanceShown(c, day))
    }

    @Test fun writesTheEntryThePhoneReads() {
        val e = PendingExpense(
            id = "tx_0f8fad5b-d9cb-469f-a165-70867728950e",
            amount = 12.35,
            category = "eating_out",
            date = "2026-03-15",
            at = "2026-03-15T09:00:00Z",
        )
        assertEquals(shared("watch-expense.json"), e.toJson())
    }

    @Test fun contextParses() {
        val c = context()!!
        assertEquals("₹", c.symbol)
        assertEquals(listOf(WatchCategory("groceries", "Groceries")), c.categories)
    }

    @Test fun unknownOrDamagedContextIsRefused() {
        assertNull(WatchContext.parse("""{"v":2,"symbol":"₹","categories":[]}"""))
        assertNull(WatchContext.parse("not json"))
        assertNull(WatchContext.parse(""))
        assertNull(WatchContext.parse("[]"))
        assertNull(WatchContext.parse("""{"v":"1","symbol":"₹","categories":[]}"""))
        assertNull(WatchContext.parse("""{"v":1,"symbol":"₹","categories":[{"k":"x"}]}"""))
    }

    @Test fun anUnreadableWidgetDocumentReadsAsOpenThePhone() {
        for (widget in listOf("""{"v":2}""", """{"v":1,"days":[]}""", "null", "7")) {
            val c = context(widget)!!
            assertNull(c.widget)
            assertEquals(Shown.OpenPhone, homeShown(c, day))
            assertEquals(Shown.OpenPhone, glanceShown(c, day))
        }
        assertEquals(Shown.OpenPhone, homeShown(null, day))
    }

    @Test fun theAppShowsTodaysAmountAndTheFaceMasksItUntilTurnedOn() {
        val off = context()
        assertEquals(Shown.Amount("₹1,240"), homeShown(off, day))
        assertEquals(Shown.Hidden("₹ ••••"), glanceShown(off, day))
        assertEquals(Shown.Amount("₹1,240"), glanceShown(context(doc(lockScreen = true)), day))
    }

    @Test fun hideAmountsMasksEverySurface() {
        val c = context(doc(hidden = true, lockScreen = true, days = "[]"))
        assertEquals(Shown.Hidden("₹ ••••"), homeShown(c, day))
        assertEquals(Shown.Hidden("₹ ••••"), glanceShown(c, day))
    }

    @Test fun hideAmountsWinsEvenIfADayWereStillThere() {
        val c = context(doc(hidden = true, lockScreen = true))
        assertEquals(Shown.Hidden("₹ ••••"), homeShown(c, day))
    }

    @Test fun noBudgetAndStaleDaysSaySo() {
        assertEquals(Shown.NoBudget, homeShown(context(doc(noBudget = true, days = "[]")), day))
        assertEquals(Shown.OpenPhone, homeShown(context(), day.plusDays(1)))
        assertEquals(Shown.OpenPhone, glanceShown(context(), day.minusDays(1)))
    }

    @Test fun shortTextNeverCutsAnAmount() {
        assertTrue(fitsShortText("₹1,240"))
        assertTrue(fitsShortText("₹12,400"))
        assertTrue(!fitsShortText("₹1,24,000"))
    }

    // Keypad

    private fun typed(keys: String) = keys.fold(AmountEntry()) { entry, key -> entry.press(key) }

    @Test fun keypad() {
        assertNull(AmountEntry().value)
        assertEquals("0", AmountEntry().display)
        assertEquals("12.50", typed("12.505").display)
        assertEquals("12", typed("12.505").backspace().backspace().backspace().display)
        assertEquals("7", typed("007").display)
        assertEquals("0.5", typed(".5").display)
        assertEquals(0.5, typed(".5").value!!, 0.0)
        assertEquals("1234567", typed("123456789").display)
        assertNull(typed("0").value)
        assertEquals("0.", typed("..").display)
        assertEquals("0", typed("x").display)
        assertEquals("", AmountEntry().backspace().text)
        assertEquals(12.0, typed("12.").value!!, 0.0)
    }

    @Test fun amountsAreWrittenWithADotInEveryLanguage() {
        val before = Locale.getDefault()
        Locale.setDefault(Locale.GERMANY)
        try {
            assertEquals("150", AmountEntry.of(150.0).display)
            assertEquals("75.50", AmountEntry.of(75.5).display)
            assertEquals(75.5, AmountEntry.of(75.5).value!!, 0.0)
        } finally {
            Locale.setDefault(before)
        }
    }

    // Voice

    @Test fun dictation() {
        assertEquals(150.0, SpokenAmount.parse("150")!!, 0.0)
        assertEquals(1200.5, SpokenAmount.parse("₹1,200.50")!!, 0.0)
        assertEquals(75.0, SpokenAmount.parse("rupees 75")!!, 0.0)
        assertEquals(150.0, SpokenAmount.parse("one hundred fifty")!!, 0.0)
        assertEquals(150.0, SpokenAmount.parse("One hundred and fifty")!!, 0.0)
        assertEquals(25.0, SpokenAmount.parse("twenty-five")!!, 0.0)
        assertEquals(2305.0, SpokenAmount.parse("two thousand three hundred five")!!, 0.0)
        assertEquals(15.0, SpokenAmount.parse("fifteen")!!, 0.0)
        for (nothing in listOf("tea", "0", "zero", "", "one two", "twenty fifteen", "hundred", "and five", "12345678")) {
            assertNull(nothing, SpokenAmount.parse(nothing))
        }
    }

    // Entries

    @Test fun anEntryHasTheShapeThePhoneAccepts() {
        // 20:00 UTC on 15 Jan 2027 is already 16 Jan in Kolkata.
        val now = Instant.parse("2027-01-15T20:00:00.123Z")
        val e = PendingExpense.make(12.345678, "eating_out", now, ZoneId.of("Asia/Kolkata"))
        // The phone's ID_RE (src/tools/lib/watchInbox.ts).
        assertTrue(e.id, Regex("^tx_[A-Za-z0-9_-]{8,64}$").matches(e.id))
        assertEquals(12.35, e.amount, 0.0)
        assertEquals("2027-01-16", e.date)
        assertEquals("2027-01-15T20:00:00Z", e.at)
        assertTrue(e.toJson().contains("\"category\":\"eating_out\""))
        assertNotEquals(e.id, PendingExpense.make(1.0, "c").id)
    }

    // Queue

    @Test fun queue() {
        val x = PendingExpense.make(12.0, "eating_out")
        val y = PendingExpense.make(5.0, "groceries")
        var q = PendingQueue().adding(x)!!.adding(x)!!
        assertEquals(1, q.items.size)
        q = q.adding(y)!!.removing(listOf(x.id, "tx_unknown"))
        assertEquals(listOf(y), q.items)
        assertEquals(q, q.removing(emptyList()))
        assertEquals(q, PendingQueue.fromJson(q.toJson()))
        var full = PendingQueue()
        repeat(PendingQueue.LIMIT) { full = full.adding(PendingExpense.make(1.0, "c"))!! }
        assertNull(full.adding(PendingExpense.make(1.0, "c")))
    }

    @Test fun aDamagedQueueKeepsWhatItCan() {
        assertEquals(PendingQueue(), PendingQueue.fromJson(null))
        assertEquals(PendingQueue(), PendingQueue.fromJson("nonsense"))
        val good = PendingExpense.make(5.0, "groceries")
        val q = PendingQueue.fromJson("""[{"id":"tx_half"},${good.toJson()},3]""")
        assertEquals(listOf(good), q.items)
    }
}
