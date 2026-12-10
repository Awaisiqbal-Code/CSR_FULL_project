# Known pre-existing issues (not introduced by the Phase 10–12 integration)

These exist on `main` (dc3b617) independently of the CSR Desktop integration and were confirmed during the isolated rehearsal on 2026-12-10. Documented here so they are not mistaken for integration regressions.

## 1. `test_api.py::test_signup_incremental_admin_analytics_and_report_isolation` — stale assertion

- **File:** `backend/tests/test_api.py:103`
- **Assertion:** `(until_at - since_at).total_seconds() < 400` for the second (incremental) `/sync/start`.
- **Reality:** `backend/app/sync_windows.py` sets `INCREMENTAL_OVERLAP = timedelta(minutes=90)` (= 5400 s). The incremental window is therefore ~5400 s, so the `< 400` assertion fails.
- **Scope:** Fails **identically on `main` and on `integration/desktop-phase10-12`**. `sync_windows.py` is **not** part of the integration patch (changed files: `config, db, main, models, schemas, security`). This is a stale test, not a code bug and not a regression.
- **Only surfaces when `test_api.py` runs in isolation.** In the full suite the module self-skips via its own data-safety guard (the global engine binds to the non-`_test` DB due to import order), so CI currently reports **147 passed / 1 skipped** on both branches.
- **Suggested fix (separate change, not part of this integration):** update the assertion to the documented overlap, e.g. `assert abs(gap - 90*60) < 120`, and/or add a `conftest.py` that binds the test engine to `TEST_DATABASE_URL` before any module imports `app.db` so the integration tests run deterministically.

## 2. Deferred: Extension 0/partial-message sync (client-side harvest)

Tracked separately in `SYNC_DIAGNOSIS.md`. Root cause is client-side `content.js` DOM harvest (not the backend); the backend saves whatever the extension sends. Out of scope for the Desktop integration; to be addressed after this work per management direction.
