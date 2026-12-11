# CSR Desktop Integration — Readiness Report (Phase 10 + 12)

**Date:** 2026-12-10 · **Mode:** read-only inspection. No code changed, no migration run, nothing pushed, no Railway/DB changes.
**Prepared for the Section 12 deployment-approval checkpoint.** Items needing access I do not have are listed as blockers.

---

## 1. Production source (verified)
| Item | Value |
|---|---|
| GitHub repo | `https://github.com/Awaisiqbal-Code/CSR_FULL_project` |
| Production branch | `main` (auto-deploys to Railway) |
| Current deployed commit (HEAD) | `dc3b617` — "Raise per-chat sync message cap to 20000 + v3.0.27 extension fix + workflow docs" |
| Working tree | clean (untracked only: `phase10/`, `phase12/`, `SYNC_DIAGNOSIS.md`, this file) |
| Backend URL | `https://csrfullproject-production.up.railway.app` |

## 2. Package inventory + checksums (verified)
- Folders present: `phase10/` (10 backend files + `backend.patch` + `MANIFEST.json`), `phase12/` (3 SQL + runbook). Paths match the MANIFEST.
- **Package integrity: PASS.** All 10 delivered files match their `bundle_sha256` in MANIFEST exactly (4 new: `identity.py`, `installation_credentials.py`, `rate_limit.py`, `sync_permissions.py`; 6 modified: `config/db/main/models/schemas/security`).
- **`production_guard.py`: correctly absent** from the bundle and not imported by any delivered file (only named in MANIFEST `excluded_local_only`). ✔ requirement "never merge production_guard".

## 3. Base-version mismatch — understood, not blocking
- **All 6 modified files' `original_sha256` differ from the current repo files.** The bundle was built against an older `backend/` snapshot than today's `main`.
- **However `git apply --check -p1 --directory=backend phase10/backend.patch` returns clean (exit 0).** The patch's context lines still match current `main`, so there is **no textual conflict** — including with the live 422 fix (the schemas hunk's context already carries `max_length=20000` and only *adds* fields/comments).
- Implication: a textual apply is safe, but because the base differs, a **semantic review of the `main.py` hunks (~600 lines) is still required before deploy** to be certain no newer production behaviour is silently overwritten between hunks. (Textual apply cannot collide; this guards against logic drift.)

### 3a. Semantic review of `main.py` (done 2026-12-10 — applied to a throwaway copy, diffed; repo untouched)
Net diff **+249 / −64**. Method: applied the patch to a scratch copy and diffed the real before/after.
- **No existing route removed.** Every removed `@app.*` line is re-added with the same path+method plus a rate-limit dependency. New endpoints are additive: `/desktop/compat`, `/sync-permissions/me`, `/admin/diagnostics/proxy-chain`, `/admin/ingest-reviews/summary`.
- **`/sync/start`, `/sync/finish`:** Extension (no `source`) keeps the exact original `SyncCheckpoint` path; Desktop (`source='desktop'`) uses `SyncSourceCheckpoint`. Preserved. ✔
- **`/sync/chats` common path PRESERVED:** every existing correction branch (`saved_txt`, image→voice, call promotion, bare-id direction/sender/text update), the `fingerprint` dedup, the 20 000 cap, and voice/call counting all remain. The only structural change is a **performance optimization**: per-row `db.add` replaced by a batched `to_insert`+`ident.insert_rows` (savepoint fallback on unique violation), and per-message `SELECT` replaced by a preloaded `_saved_by_source` that falls back to the identical query. Same rows saved, faster on large chats. ✔ (requirement: 20k cap + large-chat perf.)
- **`resolve_conversation` (identity.py:63):** exact `external_key` match returns first → Extension unchanged. The multi-candidate *conflict → hold* path is effectively **unreachable for Extension payloads** (they send no `aliases`; the alias table is UNIQUE per employee), so the Extension is not diverted here. ✔
- **NEW divert-to-review behavior (flag for validation):** three paths can now send a chat/message to `ingest_reviews` instead of saving, to prevent cross-collector duplicates/mismerges. Messages are **not lost** (recoverable; surfaced by `/admin/ingest-reviews/summary`), but they change Extension-only outcomes in edge cases:
  1. `name_fallback_conflict` — only for **id-less (name-keyed) chats** (extension couldn't read a @c.us/@lid id) whose name collides with a verified-id conversation, or that carry conflicting phone/JID signals → whole chat held (its messages not saved that run).
  2. `probable_twin` / `call_twin` — a *new* message/call is held if an existing row of the **opposite id-kind** (keyed vs keyless `source_key`) has the same direction+media+exact text within 2 minutes.
  Impact is bounded (most current-extension chats have a readable @lid/@c.us id and most messages have a source id), but it is a real behavior change. **Must be measured on the isolated restored DB with real Extension payloads before production** — count how many existing chats/messages would be held — so this does not become a second (backend-side) reason messages are missing from reports. This is independent of the known client-side harvest issue (see `SYNC_DIAGNOSIS.md`).
- **Concurrency hardening (additive):** conversation create and message insert are wrapped in `begin_nested()` + `IntegrityError` fallback, for safe concurrent Extension/Desktop writes. ✔

## 4. Extension compatibility (verified at code level)
- `/sync/start` becomes `def start_sync(data:dict|None=None, ...)`. Extension sends `{}` → `data.get('source')` absent → `source=None` → **existing `sync_checkpoints` path unchanged**. Only Desktop's `{'source':'desktop'}` uses the new `SyncSourceCheckpoint`. ✔ "preserve existing /sync/start format".
- `/sync/start` gains `dependencies=[Depends(rl_user('sync_run'))]` (rate limit). **`rl_user` keys on employee id, not IP** (`rate_limit.py`: "many employees behind one office IP are never throttled together"), so the office NAT does not throttle the fleet. Still: **verify in staging** that the Extension's existing cadence isn't limited.
- No changes to audit engine, AI, PDF, lead categorisation, reporting, Super Admin frontend, or business auth were introduced by the bundle (per runbook §0; delivered files are the 10 backend modules only).

## 5. Database scripts (reviewed — safe, additive)
- **`02-migration.sql`:** additive + idempotent only. New tables (`sync_permissions`, `conversation_aliases`, `ingest_reviews`, `sync_source_checkpoints`, `rate_limit_counters`), new nullable columns (`messages.source_key`, `messages.source_kind`, `sync_runs.source`, `security_events.source`), and one partial unique index `uq_message_source_key ON messages(conversation_id, source_key) WHERE source_key IS NOT NULL` built `CONCURRENTLY` outside the transaction. No delete/merge/rewrite. New model classes in bundle `models.py` match these objects.
- **`03-backfill.sql`:** batched by 20k id ranges, each its own transaction, touches only `source_key IS NULL`, re-runnable. Duplicate-safe: `row_number() … rn=1` + `NOT EXISTS` leaves duplicate `(conversation_id, source_key)` rows NULL, so the partial unique index cannot fail on them (matches runbook §3.3).
- **`01-preflight.sql`:** read-only; prints row counts for users/conversations/messages and schema facts (used for before/after equality check).

## 6. Blockers / missing access (cannot be done from here)
1. **No production `DATABASE_URL` / Railway DB access** → cannot take the mandatory backup, restore to an isolated copy, or rehearse migration/backfill (runbook §2, task §6). **This is the main gate.**
2. **No Railway service access** → cannot set env vars or read the current variable set to confirm nothing is overwritten.
3. **`CSR_LICENSE_TRUST` pending** → hosted License Manager not yet deployed; its public-key JSON is required before enabling licensing verification (keep env unset/placeholder-free until provided).
4. **Backend regression/integration suite not run** → needs a Postgres instance + deps; not executed, so **not claimed as passed**.
5. **`TRUSTED_PROXY_HOPS`** must stay `0` until `GET /admin/diagnostics/proxy-chain` is checked on the deployed build (runbook §5).
6. **GitHub push** is intentionally not done (awaiting authorization + the two items above).

## 7. Recommended next steps (safe, in order)
1. **Semantic review of the `main.py` hunks** against current `main` (guard against logic drift; textual apply already clean).
2. Create an **integration branch** off `main`, apply the patch there (not `main`), run the existing test suite locally against a throwaway Postgres.
3. Obtain a **production dump**, restore to an **isolated** DB, rehearse `01→02→03→01` and confirm user/conversation/message counts are identical; record timings.
4. Hold for **management authorization + `CSR_LICENSE_TRUST`** before any production migration, env change, or push to `main`.

## 8. Rollback (from runbook, confirmed sound)
- Code: redeploy previous Railway deployment/commit; new tables/columns are ignored by old code — no schema rollback needed.
- Desktop only: `CSR_REVOKED_INSTALLATIONS=<id>` or revoke in License Manager; Extension unaffected.
- Data: restore from the §2 dump only if corruption is proven.

---

## §4 — Test execution results (isolated rehearsal, 2026-12-10)

**Environment.** No production/Railway access (as required — nothing live was touched). Representative baseline = local dev DB `scholarshiphive_csr` (PostgreSQL 18.6): **2 users / 96 conversations / 1361 messages / 7 audit jobs / 171 voice assets**, on the *current-production* schema (pre-phase12). All work was done on an **isolated copy** `csr_rehearsal` in the local `csr3-postgres` container (PostgreSQL 16.16); the source was only read.

### 4.1 Backup verification — PASS
- `pg_dump` of the source → restored into isolated `csr_rehearsal`; row counts identical (2/96/1361/7/171). Only load notice was the harmless `transaction_timeout` GUC (v18→v16 text), no data impact.
- Baseline then upgraded to the exact current-production schema by running main's `create_tables()` (adds `wa_id` etc.); confirmed no phase-10 tables/columns present before migration.

### 4.2 Migration rehearsal (01→02→03→01) — PASS
- `02-migration.sql`: rc=0. Created all 5 tables (`sync_permissions, conversation_aliases, ingest_reviews, sync_source_checkpoints, rate_limit_counters`), `messages.source_key/source_kind`, `sync_runs.source`, `security_events.source`, and partial unique index `uq_message_source_key`. **All 1361 rows preserved.**
- `03-backfill.sql` (batched 20k): `source_key` filled 1361/1361, 0 null; zero `(conversation_id, source_key)` duplicates; unique index `indisvalid/indisready = true/true`.
- **Idempotency:** re-running `02` = rc 0 (all IF-NOT-EXISTS skips); re-running `03` = `UPDATE 0`. Counts unchanged throughout. **No data loss.**

### 4.3 Report / lead-categorization data integrity — PASS
- Patch changes only 6 files (`config, db, main, models, schemas, security`). **No report/classification module touched** (`reporting.py`, `audit_intelligence.py`, `audit_metrics.py`, `analysis.py`, `ai_*` all unchanged).
- Source vs migrated content checksums: conversations identical; messages non-timestamp columns identical; `occurred_at` (epoch) identical. (A raw-text checksum diff was purely pg18↔pg16 timestamptz rendering.) **Existing audit reports and lead categorization are unaffected.**

### 4.4 `ingest_reviews` divert-to-review impact — MEASURED
- **Real-data exposure = 0.** On the representative dataset, every triggering condition is absent: title collisions = 0, keyless messages = 0, desktop rows = 0, aliases = 0. Re-syncing this data would hold **zero** existing Extension messages.
- **Faithful positive controls** (real `app.identity` functions against the isolated DB, rolled back): name-keyed-vs-verified-same-name → held (correct); keyless-incoming-vs-existing-keyed look-alike → held; extension-call-vs-desktop-call ≤2 min → held; `hold()` creates exactly 1 recoverable `ingest_reviews` row and is idempotent on repeat; **negative control** (normal keyed re-sync, no keyless rows present) → **not held**.
- **Conclusion:** holds fire only on genuine cross-collector ambiguity, route to `ingest_reviews` (recoverable via `/admin/ingest-reviews/summary`, never deleted), and do not affect the normal Extension keyed-message path. For a pure-Extension production DB the only reachable trigger is a name-keyed chat whose title matches a verified-id chat of the same employee.

### 4.5 Regression suite — PASS (no new failures)
- Full backend suite on the integration branch: **147 passed, 1 skipped, 0 failed**. Main baseline: **147 passed, 1 skipped** — identical. The skip is `test_api.py`'s own data-safety guard (import-order engine binding).
- `test_api.py` run in isolation: 1 failure (`test_signup_incremental_admin_analytics_and_report_isolation`, line 103) — **also fails identically on main**. Cause: stale assertion expecting a <400 s incremental window while `INCREMENTAL_OVERLAP` is 90 min on both branches. `sync_windows.py` is not in the patch. **Pre-existing, not a patch regression.**

### 4.6 Remaining blockers before production
1. Rehearsal on an actual **production dump** (this used representative local dev data; no production access here).
2. Hosted **License Manager public-key JSON** (`CSR_LICENSE_TRUST`) — not provided; Desktop licensing stays fail-closed, Extension unaffected.
3. `TRUSTED_PROXY_HOPS` verified against the real Railway proxy chain (keep 0 until confirmed).
4. Explicit **management authorization** to migrate/deploy. (Optional: fix the stale `test_api.py:103` assertion, pre-existing.)

**Status: patch applies cleanly to current production, is internally consistent, passes the full regression suite with no new failures, and its DB migration + backfill are additive, idempotent, and lossless on representative data. The new `ingest_reviews` behavior is correct, recoverable, and holds zero existing Extension messages on representative data. Not yet deploy-ready — blocked on §4.6 (production-dump rehearsal, LM public key, proxy-hop verification, management authorization). Nothing pushed; `main` untouched at `dc3b617`; changes are committed to local branch `integration/desktop-phase10-12` (commit `cf5a74c`, not pushed).**

---

## §5 — Production backup / isolated restore / migration verification (prepared; awaiting access + final approval)

Run strictly in this order. Nothing here touches the live DB except the **read-only** `pg_dump` in step 1. Steps 2–4 run on the isolated copy; step 5 (production migration) stays blocked until final management approval.

1. **Production backup (read-only).** `pg_dump -Fc "$PROD_DATABASE_URL" -f prod_$(date +%Y%m%d_%H%M).dump` — custom format, keep **outside Git**, record size + sha256. Low load; no schema/data change.
2. **Isolated restore.** `createdb csr_prod_rehearsal` on a separate instance (NOT production); `pg_restore --no-owner --no-privileges -d csr_prod_rehearsal prod_*.dump`. Compare `users/conversations/messages/audit_jobs/voice_assets` counts vs production (must match).
3. **Migration rehearsal on the copy.** `psql -v ON_ERROR_STOP=1 -f phase12/01-preflight.sql`, then `02-migration.sql`, then loop `03-backfill.sql` over 20k id ranges to max(messages.id), then `01-preflight.sql` again. Confirm: 5 new tables, `messages.source_key/source_kind`, `uq_message_source_key` valid, `source_key` fully backfilled, **row counts unchanged**.
4. **Verification on the copy.** Content checksums of `messages` (non-timestamp cols + `occurred_at` epoch) and `conversations` must equal the pre-migration copy. Re-run `02` + `03` to confirm idempotency (`UPDATE 0`). Measure `ingest_reviews` exposure on the real production shape (title collisions / keyless / desktop rows / aliases).
5. **Production migration (BLOCKED).** Only after steps 1–4 pass on a production dump **and** written management authorization: during a quiet window, `01 → 02 → (03 loop) → 01` against production; keep the step-1 dump as rollback. Old code ignores the new columns/tables, so a code rollback needs no schema rollback.

### Access requirements (please provide)
- **Production `DATABASE_URL`** (read access) **or** a management-produced production `pg_dump` file + its server major version.
- **Isolated restore target** (separate Railway DB or local instance) with `CREATEDB` privilege — must not be production.
- Confirmation a read-only `pg_dump` of production during low traffic is acceptable (and any required window).
- **`CSR_LICENSE_TRUST`** hosted public-key JSON (pending — you will send).
- **Railway proxy-chain** details to set `TRUSTED_PROXY_HOPS` (keep `0` until verified).
- Written **management authorization** before step 5.

---

## §6 — Production licensing verification (isolated, 2026-12-11)

Verified the integration-branch `installation_credentials.verify()` against the production config. No env var was persisted and the authority **private key was never used or requested** (positive tests use a self-generated throwaway key).

**Key authenticity — PASS.** Env `CSR_LICENSE_TRUST` `kid`/`n`/`e` are **byte-identical** to the downloaded authority JSON (`csr-license-authority.json`); its `origins` = `CSR_BACKEND_PUBLIC_ORIGIN` (`https://csrfullproject-production.up.railway.app`) and `environment` = `production`. JSON parses; RSA public key is well-formed (**modulus 3072-bit**, exponent 65537, base64url round-trips). The authority JSON's fingerprint `5B56-7176-F307-C45A-1890-3A23` therefore applies to the env key by exact-match transitivity. (The fingerprint's own derivation is an LM-internal scheme — not reproducible from the public key locally; 96 hash/encoding combinations tried, none matched. Independent confirmation rests on byte-equality to the signed authority file, which is stronger than re-deriving a label.)

**`verify()` behavior — all PASS:** `enabled`=True; **rejects** a token signed by a non-authority key (real `kid`, wrong signer); **accepts** a well-formed credential signed by the trusted key; **rejects** wrong `backend_origin`, expired `valid_until`, future `issued_at` (>300 s skew), wrong `env`, wrong `kind`, unknown `kid`, revoked `installation_id` (`CSR_REVOKED_INSTALLATIONS`), tampered payload, and malformed input.

**Not affecting existing product — confirmed.** Licensing is consumed only by `sync_permissions.require_service_key`, which gates `/sync-permissions/{issue,renew,revoke}` (Desktop sync-service, `X-Sync-Service-Key`). The Extension's `/sync/start|chats|finish` use employee JWT + rate-limit only — never `require_service_key`. Reporting, AI audit, and lead-categorization modules are untouched (see §4.3/§4.5). The legacy `SYNC_SERVICE_KEY` path still works while configured.

**Remaining live check:** end-to-end positive verification with a **real LM-issued** `csr-backend-credential` (needs an Owner/LM-issued sample token or an LM test-issue endpoint). Local positive tests used a throwaway key, which fully exercises the same `verify()` code path.

---

## §7 — Secure production backup + isolated rehearsal (Windows PowerShell)

Credentials are entered at an interactive prompt (never in chat, args, or history). Replace `<PROD_HOST> <PROD_PORT> <PROD_USER> <PROD_DBNAME>` with the non-secret Railway values; you are prompted only for the password.

```powershell
# 1) Secure production backup (read-only). Password via prompt -> PGPASSWORD env (not in args/history).
$pg  = "C:\Program Files\PostgreSQL\18\bin"
$dir = "$env:USERPROFILE\csr-backups"; New-Item -ItemType Directory -Force $dir | Out-Null
$out = Join-Path $dir ("prod_{0}.dump" -f (Get-Date -Format yyyyMMdd_HHmmss))
$env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host -AsSecureString "Production DB password")))
& "$pg\pg_dump.exe" -h <PROD_HOST> -p <PROD_PORT> -U <PROD_USER> -d <PROD_DBNAME> -Fc --no-owner --no-privileges -f $out
Remove-Item Env:PGPASSWORD
(Get-FileHash $out -Algorithm SHA256).Hash; (Get-Item $out).Length    # record for integrity
& "$pg\pg_restore.exe" --list $out | Measure-Object -Line               # archive readable?
```

```powershell
# 2) Restore into an ISOLATED local DB (throwaway container; never production).
docker exec csr3-postgres psql -U csr3_local -d postgres -c "DROP DATABASE IF EXISTS csr_prod_rehearsal;" -c "CREATE DATABASE csr_prod_rehearsal OWNER csr3_local;"
& "$pg\pg_restore.exe" --no-owner --no-privileges -h 127.0.0.1 -p 5433 -U csr3_local -d csr_prod_rehearsal $out   # prompts for container pw
# Count-match vs production (run the same COUNT(*) on prod read-only and compare).
docker exec csr3-postgres psql -U csr3_local -d csr_prod_rehearsal -tAc "select (select count(*) from users),(select count(*) from conversations),(select count(*) from messages),(select count(*) from audit_jobs),(select count(*) from voice_assets)"
```

```powershell
# 3) Migration rehearsal on the isolated copy: 01 -> 02 -> 03(loop) -> 01.
docker exec -i csr3-postgres psql -U csr3_local -d csr_prod_rehearsal -v ON_ERROR_STOP=1 -f - < phase12\01-preflight.sql
docker exec -i csr3-postgres psql -U csr3_local -d csr_prod_rehearsal -v ON_ERROR_STOP=1 -f - < phase12\02-migration.sql
$max = docker exec csr3-postgres psql -U csr3_local -d csr_prod_rehearsal -tAc "select coalesce(max(id),0) from messages"
for ($lo=0; $lo -lt [int]$max; $lo+=20000) { docker exec -i csr3-postgres psql -U csr3_local -d csr_prod_rehearsal -v ON_ERROR_STOP=1 -v lo=$lo -v hi=($lo+20000) -f - < phase12\03-backfill.sql }
docker exec -i csr3-postgres psql -U csr3_local -d csr_prod_rehearsal -f - < phase12\01-preflight.sql   # confirm counts unchanged, source_key filled, index valid
```

Production migration (step 5 in §5) stays **blocked** until these pass on a real production dump and management gives written approval. Keep the step-1 dump as the rollback.

---

## §8 — Real production rehearsal results (isolated PostgreSQL 18, 2026-12-11)

Read-only backup of the live Railway DB (`railway`, PG 18.6, user `csr_ro`, read-only txn) over an SSH tunnel; restored into a dedicated throwaway **PostgreSQL 18** container (dev stack untouched). `voice_assets` **row data** excluded from the copy (1.18 GB audio BYTEA the migration never touches; prod count 27,026 recorded separately). No production writes.

**Licensing (prior turn):** production `/v1/authority` key is byte-identical to env `CSR_LICENSE_TRUST`; fingerprint reproduced exactly as `5B56-7176-F307-C45A-1890-3A23` using the LM's own algorithm with empty `ca_pem` (Railway public HTTPS), verified against LM source 1.2.0. All `verify()` claim tests pass.

**Backup / restore — PASS.** Dump 18.9 MB (`-Fc`, 96 objects). Restored counts = production exactly: **26 users / 19,512 conversations / 133,468 messages / 390 audit_jobs**.

**Migration 01→02→03→01 — PASS.** `02` 0 errors; backfill `source_key` **133,468/133,468**; unique index valid; 5/5 new tables. **Data preservation:** message and conversation content checksums **identical before/after**; counts unchanged. **Idempotent:** re-run `02` 0 errors, `03` `UPDATE 0`. (`01-preflight` errors pre-migration only on its explicitly "POST-MIGRATION ONLY" `source_key` line — it is a post-check; run after `02` it returns clean.)

**`ingest_reviews` exposure on REAL data — the one item to decide.**
- `keyless_msgs = 0`, `desktop_rows = 0`, `aliases = 0` → `probable_twin`, `call_twin`, and alias/resolve conflicts **cannot fire** on the current extension-only data.
- `name_fallback_conflict`: **318** name-keyed conversations (`wa_id IS NULL`) share a title with a verified-id conversation of the same employee. Of these **243 are empty** (hold a review marker only) and **75 hold 2,218 messages**. (Context: 12,623 name-keyed vs 6,889 verified conversations.)
- **Interpretation:** these are legacy duplicates — the same contact captured before `@lid` was readable (name key) and after (verified id). Those 2,218 messages are **already stored and remain in reports**; the migration changes nothing about them. The hold only affects a *future re-sync of a name-keyed chat that still has no readable id AND collides with a same-name verified chat*, diverting that payload to `ingest_reviews` (recoverable via `/admin/ingest-reviews/summary`, never merged or deleted). With extension v3.0.27 reading `@lid`, most such chats now sync under their verified conversation, so the realistic ongoing hold rate is below this 318 upper bound. **No data loss; management should decide whether to also run a one-time reconciliation of these duplicate pairs (separate from this migration).**

**Net:** backup, restore, additive migration, backfill and idempotency all verified on real production data with zero data loss; the only behavioral consideration is the 318 legacy name/verified duplicate pairs surfacing to the review queue on future name-keyed re-syncs. Production migration remains blocked pending management approval.

---

## §9 — Final production deployment checklist (approved to document; nothing deployed)

**A. Branch & scripts — VERIFIED.** `integration/desktop-phase10-12` @ `44fd5d8`; `main` = `dc3b617`. 10 code files (6 modified + 4 new) + `phase12/01-preflight.sql`, `02-migration.sql`, `03-backfill.sql`, `04-postcheck.sql`. Regression parity 147/147 (done; not re-run).

**B. Production env vars** (preserve ALL existing vars/secrets — `DATABASE_URL`, `JWT_SECRET`, AI keys, etc.):
`CSR_LICENSE_ENV=production`, `CSR_LICENSE_TRUST={…a01…}` (matches prod `/v1/authority`; fingerprint `5B56-7176-F307-C45A-1890-3A23`), `CSR_BACKEND_PUBLIC_ORIGIN=https://csrfullproject-production.up.railway.app`, `CSR_REVOKED_INSTALLATIONS=` (empty), `TRUSTED_PROXY_HOPS=0` (until §C step 6). **`SYNC_SERVICE_KEY` = empty** (enforce signed credentials) after confirming no production service depends on the legacy key. `SYNC_PERMISSION_DAYS`/`SYNC_CONSENT_DAYS` keep defaults (30/90).

**C. Execution order** — `[YOU]` = you perform in Railday/Railway or prod `psql`; all production-affecting steps are manual and approval-gated.
0. `[YOU]` Record the **current ACTIVE Railway deployment commit SHA** (Deployments tab) as the rollback target — expected `dc3b617`, but confirm the live one.
1. Encrypted verified backup — DONE (rollback data point).
2. `[psql]` On production run **`01-preflight → 02-migration → 03-backfill`** (loop 20k to max id) **`→ 04-postcheck`**. Additive; **triggers no Railway deploy**.
3. `[YOU]` In Railway set/confirm the §B vars and empty `SYNC_SERVICE_KEY`. **Each var change restarts the service on the CURRENT (old) code** — harmless (old code ignores `CSR_LICENSE_*`; Extension unaffected).
4. `[YOU]` Merge `integration/desktop-phase10-12` → `main` and push → **Railway auto-builds + deploys** the new code, which boots with the §B vars already set.
5. `[YOU]` Smoke test: Extension sync; Admin Portal; one AI audit + report; `GET /admin/ingest-reviews/summary`.
6. `[YOU]` `GET /admin/diagnostics/proxy-chain`, compare `forwarded_for` to your known public IP, set `TRUSTED_PROXY_HOPS` to the trailing-hop count, redeploy.

**D. Railway auto-deploy awareness.** Pushing to `main` triggers a build+deploy; **every env-var change triggers a restart/redeploy**; the `psql` migration triggers neither. So expect redeploys from step 3 (one per var batch) and step 4 (the code). Do the migration first (no deploy), set vars, then push — so the new code starts with vars present.

**E. Rollback.** `[YOU]` Redeploy the step-0 recorded prior SHA (`dc3b617`) in Railway. Old code **ignores** the new columns/tables, so **no schema rollback is needed**; the additive migration deleted/altered nothing, and the encrypted verified backup exists if ever required. To disable licensing without a rollback, unset `CSR_LICENSE_TRUST` (Extension unaffected).

**F. Legacy identity conflicts (do NOT merge/delete).** 318 name-keyed convs collide with a same-name verified conv: 243 empty, 75 holding 2,218 already-stored messages; `keyless/desktop/alias = 0`. On a future name-keyed re-sync these **divert to `ingest_reviews`**, never merged/deleted; existing data/reports unchanged. Reconciliation deferred; License Manager UI-based backend-origin management deferred.

**G. Held-message recovery (not just counted).** `ingest_reviews` stores the **complete original payload** (`payload` Text) with `reason`, `candidates`, `source`, `status='open'` — "Recoverable, never deleted." `/admin/ingest-reviews/summary` only counts. **Recovery** = read the stored `payload` (the exact JSON the collector sent) and re-ingest it after the identity is resolved (assign the correct conversation). The self-service review/resolve interface is **Phase 7 (not yet built)**; until then recovery is via the stored payload (admin/DB re-submission). No data is lost in the interim, but held chats stay out of reports until resolved.

**H. Compatibility — VERIFIED** (not re-run): Extension `/sync/*` unchanged (employee JWT + rate-limit; licensing gates only Desktop `/sync-permissions`); Admin Portal, AI audit, reporting, lead-categorization untouched; migration additive (content checksums identical).

**Genuine gates before go-live:** (1) explicit management approval; (2) `[YOU]` confirm no prod service uses the legacy `SYNC_SERVICE_KEY` before emptying it; (3) `[YOU]` confirm the live Railway SHA for rollback (step 0); (4) `TRUSTED_PROXY_HOPS` verified post-deploy (keep 0 until then). No other blockers — branch, scripts, licensing key, migration and backup are verified.

---

## §10 — Production DB migration EXECUTED (2026-12-11)

Run by the operator over the SSH tunnel with `psql -f` as the admin role; approved; rollback point = Railway deployment `3d383be9` / commit `dc3b617` + the verified encrypted DR backup. **Backend code NOT yet deployed** (still `dc3b617`).

- **Preflight (01):** baseline confirmed — 26 users / 19,512 conversations / 133,468 messages; new tables absent; `source_key` absent. No errors.
- **Migration (02):** CREATE TABLE/ALTER TABLE committed, then `CREATE INDEX CONCURRENTLY` succeeded. 5 new tables + `messages.source_key/source_kind` + `sync_runs.source` + `security_events.source` + `uq_message_source_key`. No errors.
- **Backfill (03):** 20k-row batches to max id (~154,099), `ON_ERROR_STOP`, resumable. No errors.
- **Post-check (04):** `source_key_null = 0`, `messages = 133,468`, `source_key_filled = 133,468`, `uq_message_source_key` present and `indisvalid = true`. No errors.

**Result:** additive migration applied to production with zero data loss; the old backend keeps running unaffected (it ignores the new columns/tables). Remaining: Railway env vars → backend code cutover → proxy-hop verification.
