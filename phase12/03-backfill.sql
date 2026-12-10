-- Backfill of the derived source_key column, in short batches (each its own transaction). Safe to re-run; touches only rows
-- where the new column is still NULL. Run with psql; repeat the block until it reports UPDATE 0 for the whole id range.
-- Replace :lo / :hi by consecutive ranges of 20000 ids (0-20000, 20000-40000, ...) up to max(messages.id).
-- Example for psql:  \set lo 0  \set hi 20000  then \i 03-backfill.sql
UPDATE messages m SET source_key = x.k FROM (
    SELECT id, conversation_id, k, row_number() OVER (PARTITION BY conversation_id, k ORDER BY id) rn
    FROM (SELECT id, conversation_id, upper(left(regexp_replace(source_message_id,'^(true|false)_[^_]+_([^_]+)(_.*)?$','\2','i'),64)) k FROM messages
          WHERE id > :lo AND id <= :hi AND source_key IS NULL AND source_message_id <> '') y) x
  WHERE m.id = x.id AND x.rn = 1
    AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.conversation_id = x.conversation_id AND e.source_key = x.k);
