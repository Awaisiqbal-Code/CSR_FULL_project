"""B1 — employee-specific, revocable synchronization permission (CSR Desktop 3.0).

Flow: the Desktop sync service logs the employee in through the EXISTING /auth/login
(password used once, never stored), then calls POST /sync-permissions/issue with its
service key + the fresh employee JWT + an explicit authorization flag. The backend
returns a random token ONCE and stores only its SHA-256 hash.

The token is accepted ONLY on the exact /sync/* paths listed in security.SYNC_TOKEN_PATHS
(checked inside the existing `current_user`) and on the read-only GET /sync-permissions/me.
Everywhere else it is rejected with 401; it always resolves to the employee, never admin.
"""
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import installation_credentials, models
from .config import JWT_SECRET, SYNC_PERMISSION_DAYS, SYNC_SERVICE_KEY, SYNC_CONSENT_DAYS
from .db import get_db
from .security import admin_only, bearer

from .security import SYNC_TOKEN_PREFIX as TOKEN_PREFIX  # noqa: E402
FRESH_LOGIN_SECONDS = 600          # employee JWT must come from a login within 10 minutes
RENEW_WINDOW = timedelta(days=7)   # informational: Desktop renews when <7 days remain

router = APIRouter()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _new_token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(40)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def require_service_key(x_sync_service_key: str | None = Header(default=None)) -> None:
    # Phase 10 prep: preferred = installation-specific signed credential provisioned by licensing
    # (app/installation_credentials.py). Legacy shared SYNC_SERVICE_KEY stays accepted only while configured
    # (leave it empty in production to disable it).
    creds_on = installation_credentials.enabled()
    if len(SYNC_SERVICE_KEY) < 32 and not creds_on:
        raise HTTPException(503, 'Sync permission issuance is not configured')
    if creds_on and installation_credentials.looks_like_credential(x_sync_service_key):
        if installation_credentials.verify(x_sync_service_key) is not None:
            return
        raise HTTPException(401, 'Sync service authentication failed')
    if len(SYNC_SERVICE_KEY) < 32 or not x_sync_service_key or not hmac.compare_digest(x_sync_service_key, SYNC_SERVICE_KEY):
        raise HTTPException(401, 'Sync service authentication failed')


def _employee_ok(user: models.User | None) -> bool:
    return bool(user and user.role == 'employee' and user.active and user.approved)


def credential_fingerprint(user: models.User) -> str:
    """Changes only when the employee's password changes (new salted hash). Logout, token
    expiry, closing Chrome or shutting down the employee PC do not change it (B9)."""
    return hashlib.sha256(('csr3-sync-credential:' + (user.password_hash or '')).encode()).hexdigest()


def revoke_all_for_employee(db: Session, employee_id: int, reason: str) -> int:
    """Eagerly revoke every live permission of an employee (status/password changes)."""
    rows = db.scalars(select(models.SyncPermission).where(models.SyncPermission.employee_id == employee_id,
                                                          models.SyncPermission.revoked_at.is_(None))).all()
    for p in rows:
        _revoke(db, p, reason)
    return len(rows)


def _revoke(db: Session, perm: models.SyncPermission, reason: str) -> None:
    if perm.revoked_at is None:
        perm.revoked_at = _now()
        perm.revoke_reason = reason[:60]
        db.add(models.SecurityEvent(actor_id=perm.employee_id, action=f'sync_permission_revoked:{reason}'[:80],
                                    subject_id=perm.employee_id))


def resolve_permission(token: str, db: Session, touch: bool = True) -> tuple[models.SyncPermission, models.User]:
    """Validate a sync token. Invalid states are rejected (and permanently revoked)."""
    perm = db.scalar(select(models.SyncPermission).where(models.SyncPermission.token_hash == _hash(token)))
    if not perm or perm.scope != 'sync':
        raise HTTPException(401, 'Sync permission invalid')
    if perm.revoked_at is not None:
        raise HTTPException(401, 'Sync permission revoked')
    if _aware(perm.expires_at) <= _now():
        raise HTTPException(401, 'Sync permission expired')
    user = db.get(models.User, perm.employee_id)
    if not _employee_ok(user):
        _revoke(db, perm, 'employee_inactive_or_unapproved')
        db.commit()
        raise HTTPException(401, 'Sync permission revoked: employee is not active and approved')
    if not perm.credential_fingerprint or not hmac.compare_digest(perm.credential_fingerprint, credential_fingerprint(user)):
        _revoke(db, perm, 'employee_credentials_changed')
        db.commit()
        raise HTTPException(401, 'Sync permission revoked: employee password changed')
    if touch:
        perm.last_used_at = _now()
        db.commit()
    return perm, user


def consent_start(db: Session, perm: models.SyncPermission) -> datetime:
    """Explicit authorization time of this grant (renewals inherit it; legacy rows: root of the renewal chain)."""
    if perm.consent_granted_at:
        return _aware(perm.consent_granted_at)
    cur, hops = perm, 0
    while cur.renewed_from_id and hops < 400:
        prev = db.get(models.SyncPermission, cur.renewed_from_id)
        if not prev:
            break
        cur, hops = prev, hops + 1
    return _aware(cur.consent_granted_at or cur.created_at)


def consent_end(db: Session, perm: models.SyncPermission) -> datetime:
    return consent_start(db, perm) + timedelta(days=SYNC_CONSENT_DAYS)


def _public(perm: models.SyncPermission) -> dict:
    return {'id': perm.id, 'employee_id': perm.employee_id, 'scope': perm.scope,
            'issued_by': perm.issued_by, 'wa_account_ref': perm.wa_account_ref,
            'created_at': perm.created_at.isoformat() if perm.created_at else None,
            'expires_at': _aware(perm.expires_at).isoformat(),
            'last_used_at': perm.last_used_at.isoformat() if perm.last_used_at else None,
            'renewed_from_id': perm.renewed_from_id,
            'revoked_at': perm.revoked_at.isoformat() if perm.revoked_at else None,
            'revoke_reason': perm.revoke_reason,
            'active': perm.revoked_at is None and _aware(perm.expires_at) > _now(),
            'consent_granted_at': _aware(perm.consent_granted_at).isoformat() if perm.consent_granted_at else None,
            'consent_expires_at': (_aware(perm.consent_granted_at) + timedelta(days=SYNC_CONSENT_DAYS)).isoformat() if perm.consent_granted_at else None}


def _issue(db: Session, user: models.User, issued_by: str, wa_ref: str, renewed_from: int | None = None,
           consent_at: datetime | None = None):
    token = _new_token()
    consent_at = consent_at or _now()
    expires = min(_now() + timedelta(days=SYNC_PERMISSION_DAYS), consent_at + timedelta(days=SYNC_CONSENT_DAYS))
    perm = models.SyncPermission(employee_id=user.id, token_hash=_hash(token), scope='sync',
                                 issued_by=issued_by[:120], employee_token_version=user.token_version,
                                 credential_fingerprint=credential_fingerprint(user),
                                 wa_account_ref=wa_ref[:120], created_at=_now(),
                                 expires_at=expires, renewed_from_id=renewed_from, consent_granted_at=consent_at)
    db.add(perm)
    db.flush()
    return token, perm


class IssueIn(BaseModel):
    employee_token: str = Field(min_length=20, max_length=4000)
    authorize_sync: bool
    issued_by: str = Field(default='csr-desktop', max_length=120)
    wa_account_ref: str = Field(default='', max_length=120)
    replace_existing: bool = False


class RevokeIn(BaseModel):
    reason: str = Field(default='desktop_disconnect', max_length=60)


def _bearer_sync_token(auth: HTTPAuthorizationCredentials | None) -> str:
    if not auth or not auth.credentials.startswith(TOKEN_PREFIX):
        raise HTTPException(401, 'Sync permission token required')
    return auth.credentials


@router.post('/sync-permissions/issue', status_code=201, dependencies=[Depends(require_service_key)])
def issue(data: IssueIn, db: Session = Depends(get_db)):
    if data.authorize_sync is not True:
        raise HTTPException(400, 'Explicit employee authorization is required')
    try:
        claims = jwt.decode(data.employee_token, JWT_SECRET, algorithms=['HS256'])
        user = db.get(models.User, int(claims['sub']))
        iat = int(claims['iat'])
    except (jwt.InvalidTokenError, KeyError, TypeError, ValueError):
        raise HTTPException(401, 'Employee authentication required')
    if not user or claims.get('ver') != user.token_version:
        raise HTTPException(401, 'Employee authentication required')
    if user.role != 'employee':
        raise HTTPException(403, 'Sync permission is only available for employee accounts')
    if not user.approved:
        raise HTTPException(403, 'Pending admin approval')
    if not user.active:
        raise HTTPException(403, 'Account disabled')
    if _now().timestamp() - iat > FRESH_LOGIN_SECONDS:
        raise HTTPException(401, 'Employee login is not recent; sign in again')
    from .rate_limit import enforce
    enforce(db, 'perm_issue', identity=user.id)  # Phase 8
    existing = db.scalars(select(models.SyncPermission).where(
        models.SyncPermission.employee_id == user.id, models.SyncPermission.revoked_at.is_(None))).all()
    live = [p for p in existing if _aware(p.expires_at) > _now()]
    if live and not data.replace_existing:
        raise HTTPException(409, 'This employee already has an active sync connection')
    for p in existing:
        _revoke(db, p, 'replaced')
    token, perm = _issue(db, user, data.issued_by, data.wa_account_ref)
    db.add(models.SecurityEvent(actor_id=user.id, action='sync_permission_issued', subject_id=user.id))
    db.commit()
    return {'sync_token': token, 'permission': _public(perm),
            'employee': {'id': user.id, 'employee_code': user.employee_code, 'name': user.full_name,
                         'email': user.email}}


@router.post('/sync-permissions/renew', dependencies=[Depends(require_service_key)])
def renew(auth: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)):
    tok = _bearer_sync_token(auth)
    from .rate_limit import enforce
    enforce(db, 'perm_token', identity=_hash(tok))  # Phase 8 (before validation: also throttles guessing)
    old, user = resolve_permission(tok, db, touch=False)
    # Phase 6: renewal (also by the background service) only INSIDE the original explicit authorization.
    start = consent_start(db, old)
    if start + timedelta(days=SYNC_CONSENT_DAYS) <= _now() + timedelta(minutes=1):
        raise HTTPException(403, 'Collection authorization expired: employee re-authorization required')
    token, perm = _issue(db, user, old.issued_by, old.wa_account_ref, renewed_from=old.id, consent_at=start)
    _revoke(db, old, 'renewed')
    db.commit()
    return {'sync_token': token, 'permission': _public(perm)}


@router.post('/sync-permissions/revoke', dependencies=[Depends(require_service_key)])
def revoke_self(data: RevokeIn, auth: HTTPAuthorizationCredentials | None = Depends(bearer),
                db: Session = Depends(get_db)):
    token = _bearer_sync_token(auth)
    perm = db.scalar(select(models.SyncPermission).where(models.SyncPermission.token_hash == _hash(token)))
    if not perm:
        # Closure review: only FAILED attempts are counted (token guessing); a genuine revocation is never rate limited.
        from .rate_limit import enforce
        enforce(db, 'perm_token', identity=_hash(token))
        raise HTTPException(401, 'Sync permission invalid')
    _revoke(db, perm, data.reason or 'desktop_disconnect')
    db.commit()
    return {'ok': True, 'permission': _public(perm)}


@router.get('/admin/sync-permissions')
def admin_list(employee_id: int | None = None, user: models.User = Depends(admin_only),
               db: Session = Depends(get_db)):
    q = select(models.SyncPermission).order_by(models.SyncPermission.id.desc()).limit(500)
    if employee_id is not None:
        q = q.where(models.SyncPermission.employee_id == employee_id)
    return {'permissions': [_public(p) for p in db.scalars(q).all()]}


@router.post('/admin/sync-permissions/{permission_id}/revoke')
def admin_revoke(permission_id: int, user: models.User = Depends(admin_only), db: Session = Depends(get_db)):
    perm = db.get(models.SyncPermission, permission_id)
    if not perm:
        raise HTTPException(404, 'Sync permission not found')
    _revoke(db, perm, 'admin_revoked')
    db.add(models.SecurityEvent(actor_id=user.id, action='sync_permission_admin_revoke', subject_id=perm.employee_id))
    db.commit()
    return {'ok': True, 'permission': _public(perm)}
