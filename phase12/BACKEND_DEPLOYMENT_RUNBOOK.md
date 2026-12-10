# CSR backend: Desktop integration deployment runbook (Phase 12)

For the company's backend team, who apply this to the existing production repository and Railway service.
The CSR Desktop project team did **not** touch production: no repository, database or Railway access.

## 0. What changes, what does not

* **Code:** `../phase10/backend/app/`, 10 files (4 new, 6 modified). The review diff is `../phase10/backend.patch`. File hashes are in `../phase10/MANIFEST.json`.
* **Unchanged:** audit engine, AI integration, PDF generation, lead categorisation, reporting, Super Admin frontend, existing business authentication, and the Chrome Extension and its API calls. The Extension keeps sending `{}` to `/sync/start`; only Desktop adds `{source:'desktop'}`.
* **Database:** additive migration only (`02-migration.sql`, plus the batched backfill `03-backfill.sql`). It adds new tables and columns and one unique partial index. No existing row is deleted, merged or rewritten.
* **Not included:** the local-only `production_guard.py` is deliberately excluded, and must never be merged.

## 1. Source revision check (before merging)

1. Check out the commit currently deployed on Railway, and record its SHA.
2. The bundle was built against the local copy `CSR_FULL_project/backend`. If production has moved on since then, re-run `python scripts/build_integration_bundle.py <production backend path>` from the CSR Desktop workspace and review the new patch.
3. `git apply --check backend.patch` (or merge the files by hand). **Resolve any conflict in favour of the existing production behaviour, then re-review.**
4. Run the existing backend test suite, plus a manual Extension smoke (login, capture, sync) on a staging deployment.

## 2. Backup and restore verification (mandatory)

1. Take a Railway PostgreSQL backup or snapshot, and an independent dump: `pg_dump -Fc "$DATABASE_URL" > csr-pre-desktop-<date>.dump`.
2. **Restore it into an isolated database** (not production). On that restored copy, run `01-preflight.sql`, then `02-migration.sql`, then `03-backfill.sql` over the full id range, then `01-preflight.sql` again.
3. Compare the row counts for users, conversations and messages before and after. **They must be identical.** Record how long each step took.
4. Keep the dump until the pilot has been accepted.

## 3. Production migration

1. Pick a quiet window. The Extension can stay online, because the change is additive.
2. `psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f 01-preflight.sql > preflight-before.txt`
3. `psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f 02-migration.sql`
   * The final `CREATE UNIQUE INDEX CONCURRENTLY` runs outside the transaction.
   * If it fails, the cause is duplicate `(conversation_id, source_key)` values. The backfill leaves duplicates NULL, so re-run the index statement after step 4.
4. Run `03-backfill.sql` in ranges of 20,000 ids until `max(messages.id)` is covered.
5. `psql ... -f 01-preflight.sql > preflight-after.txt`. Counts must equal those in `preflight-before.txt`.

## 4. Deploy the code and set the environment

Deploy the merged revision. Then set these on the backend service:

| Variable | Value |
|---|---|
| `CSR_LICENSE_ENV` | `production` |
| `CSR_LICENSE_TRUST` | The JSON shown in the **hosted (Railway) License Manager** → Settings → "Company backend trust configuration" (public key only; see `license_manager/RAILWAY_DEPLOYMENT_GUIDE.md` §6). Never a development key, e.g. `{"company-authority-…":{"n":"…","e":"AQAB"}}` |
| `CSR_BACKEND_PUBLIC_ORIGIN` | The exact public HTTPS origin the Desktop uses, e.g. `https://csrfullproject-production.up.railway.app` (no path, no trailing slash) |
| `CSR_REVOKED_INSTALLATIONS` | Empty. Comma-separated installation ids to block immediately, if ever needed. |
| `TRUSTED_PROXY_HOPS` | Leave at `0` until step 5 is done. |

The License Manager **signing private key never goes to the backend**. Only the public key goes into `CSR_LICENSE_TRUST`.

## 5. Proxy-chain check (rate limiting by client IP)

1. Sign in as a Super Admin and open `GET /admin/diagnostics/proxy-chain`. It shows only your own request.
2. Compare `forwarded_for` with your real public IP. Set `TRUSTED_PROXY_HOPS` to the number of Railway proxy entries to the right of your IP, which is normally `1`.
3. Re-check that `resolved_client_ip` equals your IP. If unsure, keep `0`: limits then apply per proxy, which is safe but stricter.

## 6. Acceptance (controlled pilot)

1. Backend `/health` is OK, and the Extension's login, capture and sync are unchanged.
2. The Desktop is activated with a License Manager key, and the backend accepts the installation credential (`/sync-permissions/renew` probe during activation).
3. Sign up one pilot employee from Desktop, link WhatsApp, run one manual sync, and check the messages in the existing reports.
4. Next day, check the automatic 03:00 run in Desktop → Sync History.

## 7. Rollback

* **Code:** redeploy the previous Railway deployment or commit. The added tables and columns are ignored by the old code, so no schema rollback is needed.
* **Desktop only:** set `CSR_REVOKED_INSTALLATIONS=<installation id>`, or revoke the licence in the License Manager. Sync stops; the Extension is unaffected.
* **Data:** restore from the step 2 dump **only** if data corruption is proven. Coordinate this first, because a restore loses everything written after the dump.
* **Optional schema removal:** do not drop anything during the pilot. If ever required, drop only the new objects listed in `02-migration.sql`, after a fresh backup.
