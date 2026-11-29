package co.finatrix.app.wear

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.UUID

/*
 * The watch app's logic that has no UI and no Android types, so it is checked on
 * the Mac by ordinary unit tests (LogicTest.kt). The Apple Watch twin is
 * ios/App/FinatriXWatch/WatchLogic.swift, with the reading rules of
 * ios/App/FinatriXWidget/WidgetPayload.swift.
 *
 * There is no money maths here. The safe-to-spend figure is printed from the
 * phone's document; the only numbers the watch makes are the amount the user
 * typed and the id of the entry.
 */

/** One spending category the phone offers: its key and the label it prints. */
data class WatchCategory(val k: String, val l: String)

/** What a surface shows at one moment. */
sealed interface Shown {
    data class Amount(val text: String) : Shown
    data class Hidden(val mask: String) : Shown
    data object NoBudget : Shown
    data object OpenPhone : Shown
}

/** The widget document inside the context (src/tools/lib/widgetData.ts, docs/WIDGETS.md). */
data class WidgetDoc(
    val hidden: Boolean,
    val lockScreenAmounts: Boolean,
    val mask: String,
    val noBudget: Boolean,
    /** Local calendar day `YYYY-MM-DD` to the amount as the phone prints it. */
    val days: Map<String, String>,
) {
    /** Inside the app, where looking is deliberate: the amount, unless Hide amounts is on. */
    fun home(date: LocalDate): Shown = when {
        noBudget -> Shown.NoBudget
        hidden -> Shown.Hidden(mask)
        else -> days[date.toString()]?.let { Shown.Amount(it) } ?: Shown.OpenPhone
    }

    /**
     * Watch face and tile, which anyone nearby can see: as [home], but masked
     * until the user turns the amount on in the phone app (the lock-screen rule).
     */
    fun glance(date: LocalDate): Shown {
        val shown = home(date)
        return if (shown is Shown.Amount && !lockScreenAmounts) Shown.Hidden(mask) else shown
    }

    companion object {
        /** The version this reader understands. A newer document reads as "open the phone app". */
        const val VERSION = 1

        fun parse(o: JsonObject): WidgetDoc? {
            if (o.int("v") != VERSION) return null
            val days = o.array("days") ?: return null
            val byDate = LinkedHashMap<String, String>()
            for (element in days) {
                val day = element.asObject() ?: return null
                val date = day.string("date") ?: return null
                byDate[date] = day.string("text") ?: return null
            }
            return WidgetDoc(
                hidden = o.bool("hidden") ?: return null,
                lockScreenAmounts = o.bool("lockScreenAmounts") ?: return null,
                mask = o.string("mask") ?: return null,
                noBudget = o.bool("noBudget") ?: return null,
                days = byDate,
            )
        }
    }
}

/** What the phone sends (`WatchContext`, src/tools/lib/watchData.ts). */
data class WatchContext(
    /** Currency symbol for the keypad. */
    val symbol: String,
    val categories: List<WatchCategory>,
    /** Null when the figures are in a form this app cannot read. */
    val widget: WidgetDoc?,
) {
    companion object {
        const val VERSION = 1

        /** Null for anything that is not a context this app understands. */
        fun parse(json: String): WatchContext? {
            val o = parseObject(json) ?: return null
            if (o.int("v") != VERSION) return null
            val categories = (o.array("categories") ?: return null).map { element ->
                val c = element.asObject() ?: return null
                WatchCategory(c.string("k") ?: return null, c.string("l") ?: return null)
            }
            return WatchContext(
                symbol = o.string("symbol") ?: return null,
                categories = categories,
                widget = o.get("widget")?.asObject()?.let(WidgetDoc::parse),
            )
        }
    }
}

/** What the app, tile and complication show for [context] on [date]; "open the phone app" without one. */
fun homeShown(context: WatchContext?, date: LocalDate): Shown = context?.widget?.home(date) ?: Shown.OpenPhone

fun glanceShown(context: WatchContext?, date: LocalDate): Shown = context?.widget?.glance(date) ?: Shown.OpenPhone

/** A short-text complication holds about seven characters. */
const val SHORT_TEXT_LIMIT = 7

/** Money is never printed cut off: text that does not fit is replaced, not truncated. */
fun fitsShortText(text: String): Boolean = text.codePointCount(0, text.length) <= SHORT_TEXT_LIMIT

/** One expense made on the watch. The phone's `WatchExpense` (src/tools/lib/watchInbox.ts) is this shape. */
data class PendingExpense(
    val id: String,
    val amount: Double,
    val category: String,
    /** Local calendar day on the watch, `YYYY-MM-DD`. */
    val date: String,
    /** When the user added it, ISO 8601. */
    val at: String,
) {
    fun toJson(): String = toJsonObject().toString()

    fun toJsonObject() = JsonObject().also {
        it.addProperty("id", id)
        it.addProperty("amount", amount)
        it.addProperty("category", category)
        it.addProperty("date", date)
        it.addProperty("at", at)
    }

    companion object {
        /** The id is made here, once, and never changes: it is what lets the phone ignore a repeat. */
        fun make(
            amount: Double,
            category: String,
            now: Instant = Instant.now(),
            zone: ZoneId = ZoneId.systemDefault(),
        ) = PendingExpense(
            id = "tx_" + UUID.randomUUID().toString(),
            amount = Math.round(amount * 100) / 100.0,
            category = category,
            date = now.atZone(zone).toLocalDate().toString(),
            at = now.truncatedTo(ChronoUnit.SECONDS).toString(),
        )

        fun parse(o: JsonObject): PendingExpense? {
            return PendingExpense(
                id = o.string("id") ?: return null,
                amount = o.number("amount") ?: return null,
                category = o.string("category") ?: return null,
                date = o.string("date") ?: return null,
                at = o.string("at") ?: return null,
            )
        }
    }
}

/** Entries waiting for the phone to say it has them. Newest last. */
data class PendingQueue(val items: List<PendingExpense> = emptyList()) {
    /** With [e] added, unless that id is already waiting. Null when the queue is full. */
    fun adding(e: PendingExpense): PendingQueue? = when {
        items.any { it.id == e.id } -> this
        items.size >= LIMIT -> null
        else -> PendingQueue(items + e)
    }

    /** Without the ids the phone listed as taken in. */
    fun removing(acknowledged: Collection<String>): PendingQueue {
        if (acknowledged.isEmpty()) return this
        val gone = acknowledged.toHashSet()
        return PendingQueue(items.filterNot { it.id in gone })
    }

    fun toJson(): String = JsonArray().also { array -> items.forEach { array.add(it.toJsonObject()) } }.toString()

    companion object {
        /** A day of heavy use is a few dozen entries; this only stops a runaway. */
        const val LIMIT = 200

        /** A damaged entry is dropped on its own; the rest of the queue is kept. */
        fun fromJson(json: String?): PendingQueue {
            val array = json?.let { runCatching { JsonParser.parseString(it) }.getOrNull() }
            if (array == null || !array.isJsonArray) return PendingQueue()
            return PendingQueue(array.asJsonArray.mapNotNull { it.asObject()?.let(PendingExpense::parse) })
        }
    }
}

/** The keypad's state: digits, one dot, at most two decimals. */
data class AmountEntry(val text: String = "") {
    fun press(key: Char): AmountEntry {
        if (key == '.') {
            if ('.' in text) return this
            return AmountEntry(if (text.isEmpty()) "0." else "$text.")
        }
        if (key !in '0'..'9') return this
        val dot = text.indexOf('.')
        return when {
            dot >= 0 -> if (text.length - dot > 2) this else AmountEntry(text + key)
            text == "0" -> AmountEntry(key.toString())
            text.length >= MAX_INTEGER_DIGITS -> this
            else -> AmountEntry(text + key)
        }
    }

    fun backspace() = AmountEntry(text.dropLast(1))

    /** Null until there is an amount above zero. */
    val value: Double? get() = text.removeSuffix(".").toDoubleOrNull()?.takeIf { it > 0 }

    val display: String get() = text.ifEmpty { "0" }

    companion object {
        const val MAX_INTEGER_DIGITS = 7

        fun of(value: Double) = AmountEntry(formatAmount(value))
    }
}

/** The typed amount as digits: "150" or "75.50", always with a dot whatever the watch's language. */
fun formatAmount(value: Double): String =
    String.format(Locale.US, if (value == Math.rint(value)) "%.0f" else "%.2f", value)

object SpokenAmount {
    private const val LIMIT = 10_000_000.0
    private val digits = Regex("""\d+(\.\d{1,2})?""")
    private val units = listOf(
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
        "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
    )
    private val tens = listOf("twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")

    /**
     * "150", "₹1,200.50", "rupees 75", "one hundred fifty": the first number in
     * what was said, or null. The result is shown on the keypad for the user to
     * correct before anything is saved.
     */
    fun parse(said: String): Double? {
        val cleaned = said.replace(",", "")
        val written = digits.find(cleaned)?.value?.toDoubleOrNull()
        if (written != null && written > 0 && written < LIMIT) return written
        return spelledOut(cleaned)?.takeIf { it > 0 && it < LIMIT }
    }

    /** English number words only; any other word means there is no number here. */
    private fun spelledOut(said: String): Double? {
        val words = said.lowercase(Locale.US).split(' ', '-').filter { it.isNotBlank() }
        var total = 0L
        var group = 0L
        var started = false
        for (word in words) {
            val unit = units.indexOf(word)
            val ten = tens.indexOf(word)
            when {
                word == "and" && started -> continue
                unit >= 0 -> {
                    val below = group % 100
                    // A unit may follow nothing, hundreds, or (one to nine) a ten.
                    if (below != 0L && !(below >= 20 && below % 10 == 0L && unit in 1..9)) return null
                    group += unit
                }
                ten >= 0 -> {
                    if (group % 100 != 0L) return null
                    group += (ten + 2) * 10L
                }
                word == "hundred" -> {
                    if (group !in 1L..99L) return null
                    group *= 100
                }
                word == "thousand" || word == "million" -> {
                    if (group == 0L) return null
                    total += group * if (word == "thousand") 1_000L else 1_000_000L
                    group = 0
                }
                else -> return null
            }
            started = true
        }
        return if (started) (total + group).toDouble() else null
    }
}

// Strict readers: a value of the wrong type is the same as a missing one.

private fun parseObject(json: String): JsonObject? =
    runCatching { JsonParser.parseString(json) }.getOrNull()?.asObject()

private fun JsonElement.asObject(): JsonObject? = if (isJsonObject) asJsonObject else null

private fun JsonObject.primitive(name: String) = get(name)?.takeIf { it.isJsonPrimitive }?.asJsonPrimitive

private fun JsonObject.string(name: String): String? = primitive(name)?.takeIf { it.isString }?.asString

private fun JsonObject.bool(name: String): Boolean? = primitive(name)?.takeIf { it.isBoolean }?.asBoolean

private fun JsonObject.number(name: String): Double? = primitive(name)?.takeIf { it.isNumber }?.asDouble

private fun JsonObject.int(name: String): Int? =
    number(name)?.takeIf { it == Math.rint(it) }?.toInt()

private fun JsonObject.array(name: String): JsonArray? = get(name)?.takeIf { it.isJsonArray }?.asJsonArray
