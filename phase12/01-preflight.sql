-- READ-ONLY preflight / post-check for migration 2026.12-desktop-compat-2. Prints counts and schema facts only.
SELECT current_database() AS db, version() AS server;
SELECT 'users' t, count(*) FROM users UNION ALL SELECT 'conversations', count(*) FROM conversations
 UNION ALL SELECT 'messages', count(*) FROM messages;
SELECT to_regclass('sync_permissions') IS NOT NULL AS sync_permissions, to_regclass('conversation_aliases') IS NOT NULL AS conversation_aliases,
       to_regclass('rate_limit_counters') IS NOT NULL AS rate_limit_counters;
SELECT table_name, column_name FROM information_schema.columns
 WHERE (table_name, column_name) IN (('messages','source_key'),('messages','source_message_id'),('sync_permissions','credential_fingerprint'),
                                     ('sync_permissions','consent_granted_at')) ORDER BY 1, 2;
-- POST-MIGRATION ONLY (the column does not exist before step 3):
SELECT count(*) FILTER (WHERE source_key IS NULL) AS source_key_null, count(*) AS messages FROM messages;
SELECT indexname FROM pg_indexes WHERE indexname = 'uq_message_source_key';
