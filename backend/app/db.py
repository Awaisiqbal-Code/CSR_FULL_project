import os

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, DeclarativeBase
from .config import APP_ENV, DB_URL, production_check

# Fail early rather than silently creating a local SQLite file.
production_check()
engine = create_engine(DB_URL, pool_pre_ping=True, pool_size=5, max_overflow=10)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)

class Base(DeclarativeBase):
    pass

def create_tables():
    # Initial bootstrap only. Future schema modifications require Alembic migrations.
    from . import models  # noqa: F401
    Base.metadata.create_all(bind=engine)
    # Safe additive migration for existing PostgreSQL installations. No drops.
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ"))
        conn.execute(text("ALTER TABLE security_events ADD COLUMN IF NOT EXISTS source VARCHAR(120)"))  # Phase 9: auth source
        conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS time_quality VARCHAR(20) DEFAULT 'unknown'"))
        conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_message_id VARCHAR(200) DEFAULT ''"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_message_occurred_at ON messages (occurred_at)"))
        # Additive, nullable overrides; never rewrite old chats or audit PDFs.
        conn.execute(text("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS display_name_override VARCHAR(200)"))
        conn.execute(text("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS contact_number_override VARCHAR(60)"))
        # Stable WhatsApp id + reversible archive flag (hide superseded duplicates).
        conn.execute(text("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS wa_id VARCHAR(80)"))
        conn.execute(text("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived BOOLEAN DEFAULT FALSE"))
        # Audit reporting window (additive, nullable; preserves existing audit rows).
        conn.execute(text("ALTER TABLE audit_jobs ADD COLUMN IF NOT EXISTS range_start TIMESTAMPTZ"))
        conn.execute(text("ALTER TABLE audit_jobs ADD COLUMN IF NOT EXISTS range_end TIMESTAMPTZ"))
        conn.execute(text("ALTER TABLE audit_jobs ADD COLUMN IF NOT EXISTS period_label VARCHAR(60) DEFAULT ''"))
        # Voice audio now stored in Postgres so playback survives redeploys (ephemeral
        # container disk previously wiped saved voices). Additive, nullable.
        conn.execute(text("ALTER TABLE voice_assets ADD COLUMN IF NOT EXISTS audio_data BYTEA"))
        # Scheduled daily auto-audits (additive, nullable; manual audits keep NULL).
        conn.execute(text("ALTER TABLE audit_jobs ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ"))
        conn.execute(text("ALTER TABLE audit_jobs ADD COLUMN IF NOT EXISTS auto_generated BOOLEAN DEFAULT FALSE"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_audit_jobs_scheduled_for ON audit_jobs (scheduled_for)"))
        # Employee-requested password change pending admin approval (additive, nullable).
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_password_hash VARCHAR(230)"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_password_requested_at TIMESTAMPTZ"))
        # Work shift (morning/evening) driving shift-based scheduled audits (additive,
        # nullable; existing employees stay unassigned until an admin sets a shift).
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS shift VARCHAR(10)"))
        # CSR Desktop 3.0 B9 (additive, nullable): separates Desktop sync authorization from
        # ordinary login-session invalidation. Rows without it are treated as invalid.
        conn.execute(text("ALTER TABLE sync_permissions ADD COLUMN IF NOT EXISTS credential_fingerprint VARCHAR(64)"))
        conn.execute(text("ALTER TABLE sync_permissions ADD COLUMN IF NOT EXISTS consent_granted_at TIMESTAMPTZ"))
        # CSR Desktop 3.0 Phase 5 (additive): cross-collector message identity + Desktop source coverage.
        conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_key VARCHAR(64)"))
        conn.execute(text("ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_kind VARCHAR(12)"))
        conn.execute(text("ALTER TABLE sync_runs ADD COLUMN IF NOT EXISTS source VARCHAR(12)"))
        # Phase 10 prep: the source_key backfill + unique index are a ONE-TIME migration. Production runs
        # scripts/phase10_migration.py (batched backfill, index CONCURRENTLY, no write lock) BEFORE deploying; startup then
        # only verifies. The inline path is limited to local/development/test databases, so a Railway start can never
        # turn into a long, table-locking migration; a production database without the migration refuses to start.
        if not conn.execute(text("SELECT to_regclass('uq_message_source_key') IS NOT NULL")).scalar():
            # Railway always injects RAILWAY_* variables; APP_ENV alone is not trusted (its production value is unverified)
            if APP_ENV not in ('local', 'development', 'test') or any(k.startswith('RAILWAY_') for k in os.environ):
                raise RuntimeError('CSR Desktop compatibility migration missing: run scripts/phase10_migration.py apply before deploying this backend.')
            # Backfill the canonical bare id (legacy true_/false_<chat>_<ID>[_<participant>] -> <ID>). Only the first
            # row per (conversation, id) gets it, so pre-existing duplicates (none locally) are kept, never deleted.
            conn.execute(text(r"""UPDATE messages m SET source_key=x.k FROM (
                SELECT id, k, row_number() OVER (PARTITION BY conversation_id, k ORDER BY id) rn FROM (
                  SELECT id, conversation_id, upper(left(regexp_replace(source_message_id,'^(true|false)_[^_]+_([^_]+)(_.*)?$','\2','i'),64)) k
                  FROM messages WHERE source_key IS NULL AND source_message_id <> '') y) x
                WHERE m.id=x.id AND x.rn=1 AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.conversation_id=m.conversation_id AND e.source_key=x.k)"""))
            conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_message_source_key ON messages (conversation_id, source_key) WHERE source_key IS NOT NULL"))

def get_db():
    with SessionLocal() as db:
        yield db
