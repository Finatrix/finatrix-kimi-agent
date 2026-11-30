package co.finatrix.app.wear

import android.content.Context
import android.content.SharedPreferences

/**
 * What the watch keeps: the phone's latest context and the expenses still
 * waiting to reach it. On disk, so both survive the app closing. Excluded from
 * backup (the manifest turns backup off): it holds only a copy of the phone's
 * figures and entries the phone has not taken yet.
 *
 * The listener service writes from a background thread and the screens from the
 * main one, so every read-then-write holds [lock].
 */
class WatchStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun context(): WatchContext? = prefs.getString(KEY_CONTEXT, null)?.let(WatchContext::parse)

    fun queue(): PendingQueue = PendingQueue.fromJson(prefs.getString(KEY_QUEUE, null))

    /** Saves a new entry before anything is sent. Null only if the queue is full or the write failed. */
    fun add(amount: Double, category: String): PendingExpense? = synchronized(lock) {
        val entry = PendingExpense.make(amount, category)
        val next = queue().adding(entry) ?: return null
        if (prefs.edit().putString(KEY_QUEUE, next.toJson()).commit()) entry else null
    }

    /**
     * One update from the phone. A context this app cannot read leaves the last
     * one in place. True if the stored figures changed, so the tile and watch
     * face need a redraw.
     */
    fun apply(contextJson: String?, acknowledged: List<String>): Boolean = synchronized(lock) {
        val fresh = contextJson?.takeIf {
            it != prefs.getString(KEY_CONTEXT, null) && WatchContext.parse(it) != null
        }
        val edit = prefs.edit()
        if (fresh != null) edit.putString(KEY_CONTEXT, fresh)
        if (acknowledged.isNotEmpty()) edit.putString(KEY_QUEUE, queue().removing(acknowledged).toJson())
        edit.commit()
        fresh != null
    }

    /** The phone's document is gone (the phone app was removed): keep no figures. Waiting entries stay. */
    fun clearContext() = synchronized(lock) { prefs.edit().remove(KEY_CONTEXT).commit() }

    /** Calls [onChange] on the main thread after any write. Returns the way to stop. */
    fun observe(onChange: () -> Unit): () -> Unit {
        // Held by the returned closure: SharedPreferences keeps listeners weakly.
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> onChange() }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }

    private companion object {
        const val FILE = "fx_watch"
        const val KEY_CONTEXT = "context"
        const val KEY_QUEUE = "queue"
        val lock = Any()
    }
}
