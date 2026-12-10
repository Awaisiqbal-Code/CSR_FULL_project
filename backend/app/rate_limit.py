"""CSR Desktop 3.0 Phase 8: API rate limiting backed by the EXISTING PostgreSQL database (no Redis / extra service).

Fixed-window counters in table `rate_limit_counters` (additive), updated with one atomic upsert per rule, so limits are
consistent across several backend workers / replicas. Limits are keyed by IDENTITY for authenticated endpoints
(employee id, sync-token hash, admin id) - many employees behind one office IP are never throttled together - and by
client IP only for unauthenticated endpoints (login, sign-up), plus global caps. X-Forwarded-For is trusted only for
TRUSTED_PROXY_HOPS proxies (0 by default; the production hop count is verified in Phase 10, never assumed). Exceeding a limit returns HTTP 429 with Retry-After; it never
revokes or changes a permission. Values were chosen from the real EXT 3.0.26 / Desktop request patterns (see
docs/SECURITY_RELIABILITY_REPORT.md) with ample headroom for legitimate bulk synchronization.
"""
import hashlib
import ipaddress
import logging
import os
import time
from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from .db import get_db

log = logging.getLogger('rate_limit')
ENABLED = os.getenv('RATE_LIMITS_ENABLED', '1').strip().lower() not in ('0', 'false', 'no')
TRUSTED_PROXY_HOPS = max(0, min(5, int(os.getenv('TRUSTED_PROXY_HOPS', '0') or 0)))

# group -> [(scope, limit, window_seconds)]   scope: 'id' (identity given by the caller) | 'ip' | 'global'
LIMITS: dict[str, list[tuple[str, int, int]]] = {
    'login':        [('id', 10, 900), ('ip', 100, 900), ('global', 2000, 900)],      # id = e-mail
    'signup':       [('ip', 20, 3600), ('global', 300, 3600)],
    'perm_issue':   [('id', 20, 3600), ('global', 1000, 3600)],                     # id = employee
    'perm_token':   [('id', 30, 3600), ('global', 3000, 3600)],                     # renew / revoke; id = token hash
    'perm_me':      [('id', 900, 3600)],                                            # Desktop refresh + provider pre-sync
    'sync_run':     [('id', 240, 3600), ('global', 20000, 3600)],                   # /sync/start, /sync/finish
    'sync_chats':   [('id', 1500, 600), ('global', 60000, 600)],                    # 15 chats / request
    'voice':        [('id', 2000, 600), ('global', 60000, 600)],                    # pending / upload / failure
    'admin':        [('id', 3000, 600)],
    'admin_heavy':  [('id', 60, 3600)],                                             # audit generation / PDFs
}


def client_ip(request: Request) -> str:
    """Client address for IP-scoped limits. X-Forwarded-For is IGNORED unless TRUSTED_PROXY_HOPS > 0 (secure default).
    With N trusted hops the N-th address from the right is used: entries a client prepends itself sit further left and
    are never selected. A malformed or short chain falls back to the socket peer. The real hop count of the production
    platform must be verified before it is configured (Phase 10) - it is not assumed."""
    peer = request.client.host if request.client else 'unknown'
    if TRUSTED_PROXY_HOPS:
        chain = [p.strip() for p in request.headers.get('x-forwarded-for', '').split(',') if p.strip()]
        if len(chain) >= TRUSTED_PROXY_HOPS:
            cand = chain[-TRUSTED_PROXY_HOPS]
            try:
                return str(ipaddress.ip_address(cand))
            except ValueError:
                return peer
    return peer


def _key(v) -> str:
    return hashlib.sha256(str(v).encode('utf-8')).hexdigest()[:32]


# Authentication-sensitive groups FAIL CLOSED (HTTP 503 + Retry-After) when the limiter itself cannot run: an attacker
# must not gain unlimited password / token guessing by stressing the counter table. Every other group fails open so a
# limiter fault never interrupts legitimate synchronization (those endpoints are already authenticated).
FAIL_CLOSED = frozenset({'login', 'signup', 'perm_issue', 'perm_token'})
CLEANUP_EVERY_S = 60
_last_cleanup = 0.0
_SCOPE_ORDER = {'global': 0, 'ip': 1, 'id': 2}


def _engine():
    from .db import engine  # the limiter uses its OWN pooled connection + transaction (never the request's session)
    return engine


def enforce(db: Session | None, group: str, *, identity=None, ip: str | None = None) -> None:
    """Count one request against every rule of `group`; HTTP 429 (+Retry-After) when a rule is exceeded.

    Isolation: counters are updated in a separate short transaction on a separate connection, so the limiter can never
    commit or roll back the caller's business work (`db` is accepted for call-site compatibility and not used).
    Atomicity: one INSERT .. ON CONFLICT DO UPDATE .. RETURNING per rule (row-level lock; no lost updates).
    Bounded growth: rules are evaluated global -> ip -> id and evaluation stops at the first exceeded rule, so a flood
    of new identities (e.g. random e-mails) cannot create counter rows beyond the global cap per window; expired rows
    are deleted at most once per CLEANUP_EVERY_S per process.
    """
    global _last_cleanup
    if not ENABLED:
        return
    now = datetime.now(timezone.utc)
    retry = None
    try:
        with _engine().begin() as conn:
            for scope, limit, window in sorted(LIMITS[group], key=lambda r: _SCOPE_ORDER[r[0]]):
                if scope == 'id' and identity is None:
                    continue
                if scope == 'ip' and not ip:
                    continue
                value = '*' if scope == 'global' else _key(identity if scope == 'id' else ip)
                slot = int(now.timestamp()) // window
                bucket = f'{group}:{scope}:{value}:{window}:{slot}'
                expires = datetime.fromtimestamp((slot + 1) * window, timezone.utc)
                count = conn.execute(text(
                    """INSERT INTO rate_limit_counters (bucket, count, expires_at) VALUES (:b, 1, :e)
                       ON CONFLICT (bucket) DO UPDATE SET count = rate_limit_counters.count + 1
                       RETURNING count"""), {'b': bucket, 'e': expires}).scalar()
                if count > limit:
                    retry = max(1, int((expires - now).total_seconds()))
                    break
            if time.monotonic() - _last_cleanup > CLEANUP_EVERY_S:
                _last_cleanup = time.monotonic()
                conn.execute(text('DELETE FROM rate_limit_counters WHERE expires_at < :n'), {'n': now - timedelta(minutes=5)})
    except Exception as e:  # noqa: BLE001
        if group in FAIL_CLOSED:
            log.warning('rate limiter unavailable (%s); %s refused (fail closed)', type(e).__name__, group)
            raise HTTPException(503, 'Temporarily unavailable; retry shortly', headers={'Retry-After': '30'})
        log.warning('rate limiter unavailable (%s); %s allowed (fail open)', type(e).__name__, group)
        return
    if retry is not None:
        raise HTTPException(429, 'Too many requests; retry later', headers={'Retry-After': str(retry)})


def by_ip(group: str):
    def dep(request: Request, db: Session = Depends(get_db)):
        enforce(db, group, ip=client_ip(request))
    return dep
