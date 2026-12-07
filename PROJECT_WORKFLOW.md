# CSR WhatsApp Audit System — Complete Working & Workflow

_Last updated: 2026-12-07_

This document describes the **full architecture, data model, and workflows** of the CSR
(customer-service) WhatsApp audit system: how employee WhatsApp conversations are collected,
stored, audited, and administered, plus an operations runbook for maintenance tasks such as
forcing a clean re-sync.

---

## 1. What the system does

Counselors/employees handle customer conversations on **WhatsApp Web**. This system:

1. **Collects** each employee's company-authorized WhatsApp chats and messages via a Chrome
   extension (DOM scraping).
2. **Stores** them in a central **PostgreSQL** database (hosted on Railway).
3. Lets **admins** review conversations, run quality **audits** (with optional AI analysis and
   PDF reports), and see dashboards — through a separate **Admin Web Portal**.

There is **no WhatsApp Business API** involved — the extension reads the DOM of the normal
WhatsApp Web page the employee is already logged into.

---

## 2. Architecture

```
  ┌─────────────────────────┐        HTTPS (JSON)        ┌──────────────────────────┐
  │  Employee Chrome         │  ───────────────────────► │  FastAPI backend         │
  │  Extension (per browser) │                           │  (api service on Railway)│
  │  - scrapes WhatsApp Web  │  ◄───────────────────────  │                          │
  └─────────────────────────┘        sync window          └───────────┬──────────────┘
                                                                        │
  ┌─────────────────────────┐                             ┌───────────▼──────────────┐
  │  Admin Web Portal        │  ───────────────────────►  │  PostgreSQL (same DB)     │
  │  /admin (static + API)   │  ◄───────────────────────   │                          │
  └─────────────────────────┘                             └───────────▲──────────────┘
                                                                        │ polls audit_jobs
                                                            ┌───────────┴──────────────┐
                                                            │  Audit Worker process     │
                                                            │  (python -m app.worker)   │
                                                            │  builds summary + PDF + AI │
                                                            └───────────────────────────┘
```

**Four moving parts:**

| Part | Tech | Runs where | Role |
|---|---|---|---|
| Employee extension | Chrome MV3 (JS) | each employee's Chrome | scrape WhatsApp Web, push to backend |
| Backend API | FastAPI (Python) | Railway `api` service | auth, sync endpoints, dashboard, admin APIs, serves `/admin` |
| Audit worker | Python | Railway `worker` service | processes audit jobs → analysis + PDF |
| Database | PostgreSQL | Railway Postgres | single source of truth |

Live backend URL: `https://csrfullproject-production.up.railway.app`

---

## 3. Repository layout

```
CSR_FULL_project/
├── extension/            # Shippable employee Chrome extension (branded, live Railway URL)
│   ├── manifest.json / manifest.prod.json
│   ├── content.js        # DOM scraping + anti-virtualization sweep (the v3.0.27 fix)
│   ├── page-inject.js    # MAIN-world script: reads WhatsApp React internals (stable IDs)
│   ├── background.js     # service worker: sync orchestration, alarms, backend config
│   ├── popup.html / ui.js / ui.css   # employee side-panel UI
│   └── icons/
├── backend/
│   ├── app/
│   │   ├── main.py       # FastAPI app + all HTTP endpoints
│   │   ├── models.py     # SQLAlchemy ORM (source of truth for schema)
│   │   ├── sync_windows.py  # pure window math (8-day / 90-min)
│   │   ├── worker.py     # audit job processor
│   │   ├── analysis.py / reporting.py / ai_audit.py / audit_*.py  # audit pipeline
│   │   ├── voice_storage.py / media_recovery.py / chat_overview.py / ...
│   │   └── db.py / config.py / security.py / schemas.py
│   ├── database/         # schema.sql (reference), migrations/, diagnostics/
│   └── requirements.txt / Dockerfile
├── admin-web/            # Admin portal (served at /admin): index.html, admin.js, styles.css
├── ext-local-test/       # (white-label build — see §11; may be moved/copied out)
└── *.md, *.bat           # docs + local-run helpers
```

---

## 4. Data model (PostgreSQL)

Defined in [`backend/app/models.py`](backend/app/models.py). Key tables:

| Table | Purpose | Key columns |
|---|---|---|
| `users` | employees + admins | `id`, `full_name`, `email` (unique), `employee_code` (unique), `whatsapp_number` (unique), `role` (`employee`/`admin`), `approved`, `active`, `shift` (`morning`/`evening`/NULL), `pending_password_hash` |
| `conversations` | one chat per employee | `id`, `employee_id`, `external_key` (unique per employee), `title`, `contact_number`, `*_override`, `wa_id` (stable JID/@lid), `archived`, `first_seen_at`, `last_seen_at` |
| `messages` | individual messages | `id`, `conversation_id`, `fingerprint` (unique per conversation), `sender`, `from_me`, `text`, `media`, `media_duration`, `timestamp` (raw text), `received_at` (server insert time), **`occurred_at`** (real message time, nullable), `time_quality` |
| `voice_assets` | voice-note capture state + audio bytes | `message_id`, `status`, `mime`, `audio_data` (stored in DB so it survives redeploys) |
| `sync_checkpoints` | **per-employee successful-sync watermark** | `employee_id` (PK), `last_completed_at`, `updated_at` |
| `sync_runs` | one row per sync attempt | `id`, `employee_id`, `since_at`, `planned_until`, `status`, `initial`, `batches_saved`, `completed_at` |
| `sync_logs` | per-sync stats (feeds dashboard display) | `employee_id`, `created_at`, `conversations_seen`, `new_messages`, `unread_excluded`, `window_hours`, `status` |
| `audit_jobs` | audit requests + generated PDFs | `employee_id`, `requested_by`, `range_start`/`range_end`, `period_label`, `status`, `scheduled_for`, `auto_generated`, `summary_json`, `pdf_bytes` |
| `security_events` | audit trail of sensitive actions | `actor_id`, `action`, `subject_id`, `created_at` |

**Two critical relationships for understanding sync behavior:**

- **Dedup key:** `messages (conversation_id, fingerprint)` is unique. A re-sync that sees a
  message whose fingerprint already exists **skips** it (or enriches a missing `occurred_at`).
  → To force a message to be re-pulled fresh, its row must be **deleted** first.
- **Chat identity:** `conversations (employee_id, external_key)` is unique. A re-sync matches
  existing chats by this key and inserts messages **into the same conversation row** — so
  deleting messages does not lose the chat's name/number.

---

## 5. The sync workflow (how messages get collected)

This is the heart of the system. One "sync" works like this:

### 5.1 Steps

1. **Employee opens WhatsApp Web** in Chrome with the extension installed and is **logged in**
   to the backend (employee account, approved by an admin).
2. Sync starts either **manually** (the "Sync Chats" button in the side panel) or on a
   **background alarm** — twice a day at **14:00 and 22:00 local time** (`SYNC_SCHEDULE` in
   `background.js`). Background alarms fire even with the panel closed, as long as Chrome runs
   and a WhatsApp Web tab is open.
3. The extension calls **`POST /sync/start`**. The backend computes the **window** (see §6) and
   returns `since_at` (the cutoff) and a `run` id; it records a `sync_runs` row.
4. The extension scrapes the chat list, then for each chat scrolls/harvests messages back to
   the cutoff, and sends them in batches to **`POST /sync/chats`**. The backend creates/updates
   `conversations` and inserts new `messages` (deduped by fingerprint).
5. When all batches are acknowledged, the extension calls **`POST /sync/finish`**, which
   advances the **checkpoint**: `sync_checkpoints.last_completed_at = run.planned_until`.
6. Voice notes are drained separately (`/sync/voice-pending`, `/sync/voice-upload`).

### 5.2 Scraping internals (the v3.0.27 fix)

- `page-inject.js` runs in the page's **MAIN world** and reads WhatsApp's **React fiber
  internals** to get stable message IDs (JID/@lid), so same-name contacts stay distinct.
- `content.js` scrapes the DOM. WhatsApp Web **virtualizes** the message list — off-screen rows
  collapse to empty `<div data-virtualized="true">`. The **fix shipped in v3.0.27** is a
  **step-up sweep** (`STEP()` / `settleHarvest()`): it scrolls up one viewport at a time so
  every row renders and is harvested by its stable `data-id`. **Without this fix the extension
  saves the chat list but few/no messages** — the exact "conversations but 0 messages" symptom.

### 5.3 Dedup & dating

- Each message gets a **fingerprint** (sha256 of sender + text + direction + ordinal). Re-syncs
  are safe to overlap — duplicates are ignored.
- `occurred_at` is the parsed real message time; `time_quality` records how reliable it is.
  Messages whose time cannot be parsed are stored with `occurred_at = NULL` and are **enriched
  later** when a future sync sees the same fingerprint with a usable time.

---

## 6. Time windows (very important)

Pure logic in [`backend/app/sync_windows.py`](backend/app/sync_windows.py):

| Constant | Value | Meaning |
|---|---|---|
| `INITIAL_LOOKBACK` | **8 days** | first sync (no checkpoint) pulls the last 8 days |
| `INCREMENTAL_OVERLAP` | **90 minutes** | later syncs re-check the last 90 min (for late-hydrating media) |

```
since_for_sync(now, previous_success):
    if previous_success is None:          # no checkpoint row
        return now - 8 days               # INITIAL sync
    else:
        return min(now, previous_success - 90 minutes)   # INCREMENTAL sync
```

- `previous_success` = `sync_checkpoints.last_completed_at`.
- **Client-side padding:** the extension scrapes back to `since_at − 3 days`
  (`MSG_LOOKBACK_MS = 3 days` in `background.js`). This is **extra padding before the server
  cutoff**, not a hard "last 3 days only" cap — so reopening the server window reaches further.

**Consequence that drives the runbook (§10):** once a sync completes, the checkpoint jumps to
"now", so the next sync is **incremental (last ~90 min)**. To re-pull an older range you must
**reset the checkpoint** (NULL it), which turns the next sync back into an 8-day initial pull.

---

## 7. Authentication & employee lifecycle

Endpoints in [`backend/app/main.py`](backend/app/main.py); UI in `extension/ui.js`.

- **Signup** (`POST /auth/signup`): employee submits name, company email, WhatsApp number,
  department, designation, password. Account is created **unapproved** — an admin must approve
  it before the employee can sync. Employee code is auto-assigned.
- **Login** (`POST /auth/login`): returns a bearer token stored locally. Admin-role accounts are
  rejected in the extension — admins use the web portal.
- **Forgot / change password** (`POST /auth/request-password-change`): stores a
  `pending_password_hash`; the **old password keeps working** until an admin approves the change
  (`/admin/employees/{id}/password-change/approve`).
- **Session** (`GET /auth/me`, `POST /auth/logout`).

---

## 8. Admin Web Portal

Served at **`/admin`** by FastAPI (static `admin-web/index.html` + `admin.js` + `styles.css`).
Admins sign in with an admin-role account. Capabilities (backed by `/admin/*` endpoints):

- **Employee management:** approve/activate, edit, assign **shift** (morning/evening), reset or
  approve password changes, delete.
- **Dashboards & cards** (`/dashboard`, `/admin/employee-cards`): per-employee Conversations /
  Messages / Unread-excluded counts, last sync, with date / month / custom range filters and
  bar/pie visualizations. (Counts are **date-filtered** in Asia/Karachi; "Last sync" is **not**
  filtered — see §10.3.)
- **Conversations & calls:** browse chats, verify/override contact name & number, archive/unarchive,
  merge duplicate chats, inspect call placeholders, play recovered voice notes.
- **Audits:** request audits and download report PDFs (see §9).

> ⚠️ When admin assets change, bump the `?v=` query on `admin.js`/`styles.css` in
> `admin-web/index.html`, or browsers serve the cached old files.

---

## 9. Audit workflow

1. An admin (or the daily scheduler) creates an **audit job** (`POST /audits`) for an employee
   over a window (rolling hours, previous month, or a custom range). Status = `pending`.
2. The **worker** ([`backend/app/worker.py`](backend/app/worker.py), `python -m app.worker`) polls
   `audit_jobs`, locks one pending job (`FOR UPDATE SKIP LOCKED` so multiple workers don't
   collide), and processes it:
   - `analysis.build_summary()` computes metrics over the stored messages in the window.
   - `ai_audit.run_optional_ai()` adds optional AI analysis (if configured).
   - `reporting.generate_pdf()` renders a PDF, stored in `audit_jobs.pdf_bytes`.
   - Status → `completed`.
3. Admins download the PDF (`GET /audits/{id}/pdf`) or a drill-down PDF.
4. **Scheduled audits:** `audit_schedule.ensure_daily_batch()` creates a daily batch gated by
   `scheduled_for`; employees with a `shift` get automatic reports, those with no shift do not.

---

## 10. Operations runbook — forcing a clean re-sync

Use this when messages for a date range are missing (e.g. they were synced by a **buggy old
extension** that saved chats but not messages). Goal: delete the affected messages so dedup
doesn't block them, reopen the window, and let the **fixed extension (v3.0.27)** re-pull.

> **Always back up first:** `pg_dump "<DATABASE_URL>" -Fc -f backup.dump`, or use Railway's
> Postgres backup. Run SQL in Railway → Postgres → Data/Query, or `psql "<DATABASE_URL>"`.
> `+05` = Pakistan local midnight; use `+00` for UTC.

### 10.1 Delete the affected messages + reopen the window

```sql
BEGIN;
-- preview
SELECT count(*) FROM messages WHERE occurred_at >= TIMESTAMPTZ '2026-12-01 00:00:00+05';
-- delete only messages in the range (all employees); chats/names/numbers are untouched
DELETE FROM messages WHERE occurred_at >= TIMESTAMPTZ '2026-12-01 00:00:00+05';
-- reopen the window for everyone (next sync becomes an 8-day initial pull)
DELETE FROM sync_checkpoints;
COMMIT;   -- or ROLLBACK;
```

Then each employee, **on v3.0.27**, opens WhatsApp Web and clicks **Sync**.

### 10.2 Re-resetting employees who re-synced on the OLD extension

A sync on the old extension inserts no messages **but still advances the checkpoint** (window
shrinks to ~90 min). You do **not** delete messages again (there are none) — you just reset
their checkpoint so v3.0.27 does a full pull. Reset everyone with 0 messages in the range:

```sql
DELETE FROM sync_checkpoints sc
WHERE sc.last_completed_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM conversations c
    JOIN messages m ON m.conversation_id = c.id
    WHERE c.employee_id = sc.employee_id
      AND m.occurred_at >= TIMESTAMPTZ '2026-12-01 00:00:00+05'
  );
```

Or target one person: `DELETE FROM sync_checkpoints WHERE employee_id = <id>;`

### 10.3 Tracking progress (don't trust the dashboard "Last sync")

The dashboard's **"Last sync" falls back to `sync_logs`** when a checkpoint is missing, so it can
show a stale pre-cleanup time. The reliable signal of "re-synced since cleanup" is
`sync_checkpoints`. Track real progress with:

```sql
SELECT u.full_name, u.employee_code,
       sc.last_completed_at AS resynced_since_cleanup,
       count(m.id) FILTER (WHERE m.occurred_at >= TIMESTAMPTZ '2026-12-01 00:00:00+05') AS dec_msgs
FROM users u
LEFT JOIN sync_checkpoints sc ON sc.employee_id = u.id
LEFT JOIN conversations c      ON c.employee_id = u.id
LEFT JOIN messages m           ON m.conversation_id = c.id
WHERE u.role = 'employee'
GROUP BY u.id, u.full_name, u.employee_code, sc.last_completed_at
ORDER BY sc.last_completed_at DESC NULLS LAST;
```

Read it as:
- `resynced_since_cleanup = NULL` → hasn't re-synced yet.
- `dec_msgs > 0` → ✅ fixed extension working.
- `resynced_since_cleanup` set **but** `dec_msgs = 0` → ⚠️ synced on the **old extension**; reset
  their checkpoint (§10.2) and get them onto v3.0.27.

Optional cosmetic: `DELETE FROM sync_logs;` clears stale "Last sync" display (no effect on syncing).

### 10.4 Golden rule

**Install v3.0.27 *before* syncing.** Any sync on the old version adds no messages but advances
the checkpoint — so a mistaken old-version sync just needs a checkpoint reset (no message delete).

---

## 11. White-label build (`ext-local-test/`)

A generic, redistributable variant ("for everyone to use") of the extension, kept separate from
the branded shippable `extension/`:

- All "Scholarshiphive" branding removed; product name is the neutral **"CSR WhatsApp Sync"**.
- **No hardcoded backend URL** (`DEFAULT_API_BASE = ''`). On first install a **"Connect your
  backend"** screen asks the user to enter+save their backend URL; after login a **"Change
  backend URL"** option lets them update it (changing it signs them out).
- Validation accepts **any HTTPS backend** (plus `http://localhost`/`127.0.0.1` for dev), and
  `host_permissions` is broadened to `https://*/*` to avoid CORS to arbitrary backends.
- Replace the placeholder contact email in its `PRIVACY.md` before distributing.

The branded `extension/` build keeps the live Railway URL baked in and is the one published to
the Chrome Web Store.

---

## 12. Deployment

- **Railway** hosts three services: the **FastAPI api**, the **audit worker**
  (`python -m app.worker`), and **PostgreSQL**. No Vercel / n8n dependency.
- The **api** service also serves the admin portal at `/admin`.
- Employees install the **Chrome extension** in their own browsers (Railway does not run it).
- See `DEPLOYMENT.md`, `DEPLOY_BUNDLE_NOTES.md`, and `RESTORE_DB.md` for deploy/restore detail.

### Local development
1. Configure `backend/.env` (`DATABASE_URL=postgresql+psycopg://...`, JWT secret). Never commit it.
2. `SETUP_LOCAL.bat` (clean installs only) → `START_API_LOCAL.bat` + `START_WORKER_LOCAL.bat`.
3. Load `extension/` unpacked at `chrome://extensions`.
4. Admin portal at `http://127.0.0.1:8000/admin`.

---

## 13. Troubleshooting quick reference

| Symptom | Likely cause | Fix |
|---|---|---|
| Chats present, **0 messages** after sync | **old extension** (pre-v3.0.27 virtualization bug) | install v3.0.27, reset checkpoint (§10.2), re-sync |
| Re-sync only pulls last ~90 min | checkpoint already advanced | reset checkpoint → initial 8-day pull |
| Deleted messages don't come back on sync | fingerprint dedup, or window not reopened | ensure rows deleted **and** checkpoint reset |
| "Last sync" shows old time after cleanup | dashboard falls back to `sync_logs` | cosmetic only; optionally `DELETE FROM sync_logs;` |
| Fresh install can't reach backend (white-label) | no backend URL entered | enter it on the "Connect your backend" screen |
| Admin portal shows old UI after deploy | cached `admin.js`/`styles.css` | bump `?v=` in `admin-web/index.html` |

---

## 14. Privacy & safety notes

- Only **company-authorized** WhatsApp accounts should be used; employees are told about periodic
  syncing at signup.
- Message access is restricted to authorized admins; keep DB backups and a retention policy.
- WhatsApp DOM scraping is **unofficial** and can break when WhatsApp Web changes — the
  virtualization sweep (§5.2) is one example of adapting to that fragility.
- Time-series views **exclude** records without a reliable `occurred_at` rather than guessing.
