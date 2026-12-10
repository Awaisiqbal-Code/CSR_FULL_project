-- READ-ONLY POST-MIGRATION check for 2026.12-desktop-compat-2. Run ONLY after 02-migration + 03-backfill.
-- References columns/indexes that do not exist before the migration; safe to re-run.
SELECT count(*) FILTER (WHERE source_key IS NULL) AS source_key_null,
       count(*)                                   AS messages,
       count(*) FILTER (WHERE source_key IS NOT NULL) AS source_key_filled
  FROM messages;
SELECT indexname FROM pg_indexes WHERE indexname = 'uq_message_source_key';
SELECT indisvalid AS uq_index_valid FROM pg_index WHERE indexrelid = 'uq_message_source_key'::regclass;
