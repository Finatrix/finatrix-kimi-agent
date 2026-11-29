package co.finatrix.app.watch;

/**
 * The names the phone and the Wear OS app share on the Wearable Data Layer
 * (docs/WATCH.md). This one file is compiled into both apps, so the two sides
 * cannot drift apart.
 *
 * Down: one item at CONTEXT, written by the phone: the app's WatchContext JSON
 * (src/tools/lib/watchData.ts), the ids it has saved, and when it was sent.
 *
 * Up: one item per quick add at EXPENSE_PREFIX + id, written by the watch and
 * deleted by the phone once the app has saved it.
 */
public final class WatchPaths {

    public static final String CONTEXT = "/fx/context";
    public static final String EXPENSE_PREFIX = "/fx/expense/";

    /** String: WatchContext JSON. */
    public static final String KEY_CONTEXT = "context";
    /** String list: ids the phone has taken in, newest first. */
    public static final String KEY_ACKED = "acked";
    /** Long: phone clock when written. Also makes every write a change, so it is delivered. */
    public static final String KEY_SENT = "sent";
    /** String: one expense as JSON (WatchExpense, src/tools/lib/watchInbox.ts). */
    public static final String KEY_EXPENSE = "expense";

    private WatchPaths() {}
}
