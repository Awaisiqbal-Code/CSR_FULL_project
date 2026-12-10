-- CSR Desktop 3.0 -> existing CSR production schema. Migration 2026.12-desktop-compat-2 (generated from scripts/phase10_migration.py).
-- ADDITIVE and IDEMPOTENT: CREATE ... IF NOT EXISTS / ADD COLUMN IF NOT EXISTS only. Deletes, merges or rewrites NO existing data.
-- Run order: 1) verified backup  2) 01-preflight (read-only)  3) this file  4) 03-backfill  5) 01-preflight again.
-- Apply to an isolated restored COPY of production first. psql -v ON_ERROR_STOP=1 -f 02-migration.sql
BEGIN;
CREATE TABLE IF NOT EXISTS sync_permissions (
        id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES users(id), token_hash VARCHAR(64) NOT NULL UNIQUE,
        scope VARCHAR(20) NOT NULL DEFAULT 'sync', issued_by VARCHAR(120) NOT NULL DEFAULT '', employee_token_version INTEGER NOT NULL,
        credential_fingerprint VARCHAR(64), wa_account_ref VARCHAR(120) NOT NULL DEFAULT '', created_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ NOT NULL, last_used_at TIMESTAMPTZ, renewed_from_id INTEGER, revoked_at TIMESTAMPTZ,
        revoke_reason VARCHAR(60) NOT NULL DEFAULT '', consent_granted_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS ix_sync_permissions_employee_id ON sync_permissions (employee_id);
ALTER TABLE sync_permissions ADD COLUMN IF NOT EXISTS credential_fingerprint VARCHAR(64);
ALTER TABLE sync_permissions ADD COLUMN IF NOT EXISTS consent_granted_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS conversation_aliases (
        id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES users(id),
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, alias VARCHAR(80) NOT NULL,
        kind VARCHAR(10) NOT NULL, evidence VARCHAR(30) NOT NULL, created_at TIMESTAMPTZ,
        CONSTRAINT uq_conversation_alias UNIQUE (employee_id, alias));
CREATE INDEX IF NOT EXISTS ix_conversation_aliases_employee_id ON conversation_aliases (employee_id);
CREATE INDEX IF NOT EXISTS ix_conversation_aliases_conversation_id ON conversation_aliases (conversation_id);
CREATE TABLE IF NOT EXISTS ingest_reviews (
        id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES users(id), conversation_id INTEGER,
        kind VARCHAR(30) NOT NULL, reason VARCHAR(300) NOT NULL, candidates VARCHAR(300) NOT NULL DEFAULT '',
        source VARCHAR(12) NOT NULL DEFAULT '', payload TEXT NOT NULL, payload_hash VARCHAR(64) NOT NULL,
        status VARCHAR(15) NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ,
        CONSTRAINT uq_ingest_review_payload UNIQUE (employee_id, payload_hash));
CREATE INDEX IF NOT EXISTS ix_ingest_reviews_employee_id ON ingest_reviews (employee_id);
CREATE TABLE IF NOT EXISTS sync_source_checkpoints (
        employee_id INTEGER NOT NULL REFERENCES users(id), source VARCHAR(12) NOT NULL,
        last_completed_at TIMESTAMPTZ, updated_at TIMESTAMPTZ, PRIMARY KEY (employee_id, source));
CREATE TABLE IF NOT EXISTS rate_limit_counters (bucket VARCHAR(200) PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL);
CREATE INDEX IF NOT EXISTS ix_rate_limit_counters_expires_at ON rate_limit_counters (expires_at);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_key VARCHAR(64);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_kind VARCHAR(12);
ALTER TABLE sync_runs ADD COLUMN IF NOT EXISTS source VARCHAR(12);
ALTER TABLE security_events ADD COLUMN IF NOT EXISTS source VARCHAR(120);
COMMIT;

-- Index (outside the transaction; CONCURRENTLY where the statement allows it):
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_message_source_key ON messages (conversation_id, source_key) WHERE source_key IS NOT NULL;
