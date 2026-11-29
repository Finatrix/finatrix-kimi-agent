package co.finatrix.app.watch;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

public class WatchInboxTest {

    private static final String ID = "tx_0f8fad5b-d9cb-469f-a165-70867728950e";

    @Test
    public void takesAnEntryOnlyUnderItsOwnName() {
        assertTrue(WatchInbox.accepts(ID, ID));
        assertFalse(WatchInbox.accepts(ID, "tx_other"));
        assertFalse(WatchInbox.accepts(ID, null));
        assertFalse(WatchInbox.accepts("", ""));
        assertFalse(WatchInbox.accepts("a/b", "a/b"));
        assertFalse(WatchInbox.accepts("a\nb", "a\nb"));
        String longId = String.join("", Collections.nCopies(81, "x"));
        assertFalse(WatchInbox.accepts(longId, longId));
    }

    @Test
    public void fullInboxStillReplacesWhatItHolds() {
        assertTrue(WatchInbox.hasRoom(WatchInbox.INBOX_LIMIT - 1, false));
        assertFalse(WatchInbox.hasRoom(WatchInbox.INBOX_LIMIT, false));
        assertTrue(WatchInbox.hasRoom(WatchInbox.INBOX_LIMIT, true));
    }

    @Test
    public void acknowledgedIdsAreNewestFirstWithoutRepeats() {
        List<String> acked = WatchInbox.acknowledge(Arrays.asList("b", "a"), Arrays.asList("c", "a", "c", "", null));
        assertEquals(Arrays.asList("c", "b", "a"), acked);
    }

    @Test
    public void acknowledgedIdsAreBounded() {
        List<String> many = new ArrayList<>();
        for (int i = 0; i < WatchInbox.ACKED_LIMIT + 5; i++) many.add("tx_" + i);
        List<String> acked = WatchInbox.acknowledge(Arrays.asList("old"), many);
        assertEquals(WatchInbox.ACKED_LIMIT, acked.size());
        assertEquals("tx_0", acked.get(0));
        assertFalse(acked.contains("old"));
    }

    @Test
    public void idsSurviveStorage() {
        List<String> ids = Arrays.asList("tx_a", "tx_b");
        assertEquals(ids, WatchInbox.readIds(WatchInbox.writeIds(ids)));
        assertTrue(WatchInbox.readIds(null).isEmpty());
        assertTrue(WatchInbox.readIds("").isEmpty());
    }
}
