-- Raise the per-user cloud backup cap from 1 MB to 8 MiB (2.0.1 audit M23).
--
-- The 1 MB cap was sized for "KB-scale" data, but a few years of expenses,
-- receipts metadata and budgets passes it. Past the cap every save failed the
-- check constraint and the app showed "Sync failed" forever, with no way out.
--
-- Why 8 MiB (8 388 608 bytes):
--   * The blob is a copy of what the device keeps in localStorage, which
--     browsers and the iOS/Android web views cap at about 5 million UTF-16
--     characters per origin. JSON escaping of the nested values adds roughly
--     10–30 %, so the largest blob a real device can hold serialises to about
--     6–7 MB. 8 MiB sits above that, so no honest user can reach it.
--   * It still bounds what one account can store (the cap exists to stop a
--     signed-in user writing an unbounded blob).
--   * pg_column_size() measures the stored jsonb, which is never larger than
--     the JSON text the client sends: jsonb keeps strings unescaped and TOAST
--     compresses it further. The client refuses to upload a blob whose JSON
--     text is over the same number (src/tools/cloudSyncLimit.ts,
--     TOOL_DATA_MAX_BYTES), so anything the client sends fits here, and a test
--     keeps the two numbers equal.
--
-- NOT VALID + VALIDATE keeps the ACCESS EXCLUSIVE lock to the catalogue change;
-- the scan of existing rows (all under the old, smaller cap) runs under a
-- weaker lock. Idempotent: safe to run twice.

alter table public.tool_data drop constraint if exists tool_data_size_cap;
alter table public.tool_data add constraint tool_data_size_cap
  check (pg_column_size(data) <= 8388608) not valid;
alter table public.tool_data validate constraint tool_data_size_cap;
