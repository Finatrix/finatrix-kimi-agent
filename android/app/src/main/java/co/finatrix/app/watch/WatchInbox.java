package co.finatrix.app.watch;

import java.util.ArrayList;
import java.util.List;

/**
 * The rules of the phone's watch inbox, with no Android types so they are unit
 * tested (WatchInboxTest). The same limits as ios/App/App/WatchBridge.swift.
 */
final class WatchInbox {

    /** Bounded, so a misbehaving sender cannot fill the phone: the app drains it on every foreground. */
    static final int INBOX_LIMIT = 500;
    /** Saved ids sent back to the watch, so it can drop them. */
    static final int ACKED_LIMIT = 200;
    private static final int ID_LIMIT = 80;

    /**
     * An item is taken only when the id inside it is the id it is named after:
     * the app acknowledges by the inner one, and the item is deleted by name.
     * The app then validates every field (src/tools/lib/watchInbox.ts).
     */
    static boolean accepts(String pathId, String entryId) {
        return entryId != null && !entryId.isEmpty() && entryId.length() <= ID_LIMIT
            && entryId.indexOf('/') < 0 && entryId.indexOf('\n') < 0 && entryId.equals(pathId);
    }

    /** Whether the inbox may store an entry. One already there may always be replaced. */
    static boolean hasRoom(int size, boolean alreadyThere) {
        return alreadyThere || size < INBOX_LIMIT;
    }

    /** The stored list: one id per line, newest first. */
    static List<String> readIds(String stored) {
        List<String> ids = new ArrayList<>();
        if (stored == null) return ids;
        for (String id : stored.split("\n")) {
            if (!id.isEmpty()) ids.add(id);
        }
        return ids;
    }

    static String writeIds(List<String> ids) {
        return String.join("\n", ids);
    }

    /** {@code acked} with the new ids in front, without repeats, bounded. */
    static List<String> acknowledge(List<String> acked, List<String> ids) {
        List<String> next = new ArrayList<>();
        for (String id : ids) {
            if (id != null && !id.isEmpty() && id.indexOf('\n') < 0 && !acked.contains(id) && !next.contains(id)) {
                next.add(id);
            }
        }
        next.addAll(acked);
        return new ArrayList<>(next.subList(0, Math.min(next.size(), ACKED_LIMIT)));
    }

    private WatchInbox() {}
}
